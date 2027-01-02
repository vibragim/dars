import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { coverKey, COVERS_PREFIX, coverStore } from './cover-store';
import { RUTUBE_ID, VK_VIDEO_ID } from './library';
import type { ObjectStorage } from './storage';
import {
  downloadThumbnail,
  imageType,
  MAX_COVER_BYTES,
  YOUTUBE_ID,
  youtubeCoverUrl,
  type CoverSource,
} from './thumbnails';
import { allowedThumbnail } from './video-meta';

const { contentItems } = schema;

/**
 * Перенос обложек на сервер, с которого площадка не открывается (ADR 0024):
 * список на сервере → скачивание там, где связь есть → загрузка на сервере.
 * Между шагами — текст, одна обложка в строке. Строкам не доверяем: они
 * побывали на другом компьютере.
 */
const VALID_ID: Record<CoverSource, RegExp> = {
  youtube: YOUTUBE_ID,
  rutube: RUTUBE_ID,
  vk: VK_VIDEO_ID,
};
const SOURCES = Object.keys(VALID_ID) as CoverSource[];

export type CoverRef = { source: CoverSource; id: string; url: string };

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseId(row: Record<string, unknown> | null): Pick<CoverRef, 'source' | 'id'> | null {
  const source = SOURCES.find((s) => s === row?.source);
  if (!source || typeof row?.id !== 'string' || !VALID_ID[source].test(row.id)) return null;
  return { source, id: row.id };
}

/** Адрес картинки: YouTube — по id, остальные — только с серверов площадки. */
const urlOf = (source: CoverSource, id: string, url: unknown): string | null =>
  source === 'youtube' ? youtubeCoverUrl(id) : allowedThumbnail(source, url);

/** Ролики сайта (и черновики), обложек которых в хранилище ещё нет. */
export async function missingCovers(db: Database, storage: ObjectStorage): Promise<CoverRef[]> {
  const rows = await db
    .selectDistinct({
      source: contentItems.source,
      id: contentItems.externalId,
      url: contentItems.thumbnailUrl,
    })
    .from(contentItems)
    .where(
      and(
        inArray(contentItems.source, SOURCES),
        isNotNull(contentItems.externalId),
        isNull(contentItems.deletedAt),
      ),
    );
  const have = await storage.list(COVERS_PREFIX);
  const missing = new Map<string, CoverRef>();
  for (const row of rows) {
    const ref = parseId(row);
    const url = ref && urlOf(ref.source, ref.id, row.url);
    if (!ref || !url) continue;
    const key = coverKey(ref.source, ref.id);
    if (!have.has(key)) missing.set(key, { ...ref, url });
  }
  return [...missing.values()];
}

/**
 * Обложка YouTube, которую скачал браузер команды (ADR 0031). Браузеру не доверяем:
 * ролик должен быть на сайте, картинка — картинкой, готовая обложка не заменяется.
 */
export async function acceptCover(
  db: Database,
  storage: ObjectStorage,
  id: string,
  bytes: Uint8Array,
): Promise<{ ok: true } | { ok: false; error: 'not_found' | 'already' | 'bad_cover' }> {
  const ref = parseId({ source: 'youtube', id });
  if (!ref) return { ok: false, error: 'not_found' };
  const [known] = await db
    .select({ id: contentItems.id })
    .from(contentItems)
    .where(
      and(
        eq(contentItems.source, 'youtube'),
        eq(contentItems.externalId, id),
        isNull(contentItems.deletedAt),
      ),
    )
    .limit(1);
  if (!known) return { ok: false, error: 'not_found' };
  const type = imageType(bytes);
  if (!type || bytes.byteLength > MAX_COVER_BYTES.youtube) return { ok: false, error: 'bad_cover' };
  const store = coverStore(storage, 'youtube');
  if (await store.get(id)) return { ok: false, error: 'already' };
  await store.put(id, { body: new Uint8Array(bytes).buffer, type });
  return { ok: true };
}

/** Строка списка → строка с картинкой; null — не скачалась. */
export async function fetchCover(line: string, fetcher: typeof fetch): Promise<string | null> {
  const row = parse(line);
  const ref = parseId(row);
  const url = ref && urlOf(ref.source, ref.id, row?.url);
  if (!ref || !url) return null;
  const thumb = await downloadThumbnail(url, {
    fetch: fetcher,
    maxBytes: MAX_COVER_BYTES[ref.source],
    timeoutMs: 20_000,
  });
  return thumb && JSON.stringify({ ...ref, data: Buffer.from(thumb.body).toString('base64') });
}

/** Строка с картинкой → хранилище; false — строка не подошла. */
export async function loadCover(line: string, storage: ObjectStorage): Promise<boolean> {
  const row = parse(line);
  const ref = parseId(row);
  if (!ref || typeof row?.data !== 'string') return false;
  const bytes = new Uint8Array(Buffer.from(row.data, 'base64'));
  const type = imageType(bytes);
  if (!type || bytes.byteLength > MAX_COVER_BYTES[ref.source]) return false;
  await coverStore(storage, ref.source).put(ref.id, { body: bytes.buffer, type });
  return true;
}
