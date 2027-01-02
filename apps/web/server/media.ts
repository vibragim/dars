import { and, asc, eq, inArray, lt, ne, notExists, or, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { DOCUMENT_MIME, kindFromName } from '@/lib/document-kind';
import { checkDocument, readLimited, type DocumentError } from './documents';
import { pgCode } from './pg-error';
import type { ObjectStorage } from './storage';

const { mediaAssets, contentItems, attachments, collections } = schema;

/**
 * Загрузка файла частями (resumable): звук урока (ADR 0008) или материал —
 * PDF и Word (ADR 0013). Браузер режет файл на части и отправляет их по одной;
 * после обрыва спрашивает, какие уже дошли, и досылает остальные. Части
 * складываются в S3 multipart upload.
 *
 * Звук после сборки ждёт обработчика (ffprobe, ffmpeg); документ проверяется
 * по содержимому сразу (server/documents.ts) и сразу готов или отклонён.
 *
 * Права (content.edit) проверяет вызывающий код; здесь — что загрузка своя.
 */

/** 5 МиБ — минимальный размер части в S3; на мобильной сети одна часть уходит быстро. */
export const PART_SIZE = 5 * 1024 * 1024;
/** Два часа без сжатия (WAV) — около 1,3 ГБ; берём с запасом. */
export const MAX_AUDIO_BYTES = 2 * 1024 ** 3;
/** PDF книги со сканами страниц бывает в сотни мегабайт. */
export const MAX_DOCUMENT_BYTES = 500 * 1024 ** 2;
const STALE_AFTER_MS = 7 * 24 * 3600_000;
/** Незавершённых загрузок на человека: хранилище не забить брошенными частями. */
const MAX_OPEN_UPLOADS = 5;
/** Загрузка без новых частей дольше часа брошена: ради новой её можно убрать. */
const IDLE_AFTER_MS = 3600_000;

/**
 * Тип звукового файла от браузера — только подсказка (телефоны часто присылают
 * пустой). Настоящую проверку делает обработчик через ffprobe.
 */
function acceptableMime(mime: string): boolean {
  return mime === '' || mime === 'application/octet-stream' || /^audio\/[\w.+-]+$/.test(mime);
}

function cleanName(name: string): string {
  return (
    name
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 255) || 'audio'
  );
}

type Fail<E extends string> = { ok: false; error: E };

/** Звук урока или материал к уроку и плейлисту (PDF, Word): разные проверки и ограничения. */
export const UPLOAD_PURPOSES = ['audio', 'document'] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];
/** Какие куски файла читаем при проверке документа: начало, хвост и оглавление ZIP. */
const MAX_CHECK_READ = 5 * 1024 * 1024;

export function createMediaUploads(deps: {
  db: Database;
  storage: ObjectStorage;
  now?: () => Date;
  partSize?: number;
}) {
  const { db, storage } = deps;
  const now = deps.now ?? (() => new Date());
  const partSize = deps.partSize ?? PART_SIZE;
  const partCountOf = (size: number) => Math.max(1, Math.ceil(size / partSize));

  async function own(userId: string, assetId: string) {
    const [row] = await db
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.createdBy, userId)));
    return row ?? null;
  }

  const uploading = (assetId: string) =>
    and(eq(mediaAssets.id, assetId), eq(mediaAssets.status, 'uploading'));

  /** Отметить, что загрузка жива. false — она уже не идёт (завершена или убрана). */
  async function touch(assetId: string): Promise<boolean> {
    const rows = await db
      .update(mediaAssets)
      .set({ updatedAt: now() })
      .where(uploading(assetId))
      .returning({ id: mediaAssets.id });
    return rows.length > 0;
  }

  /** Чем кончилась уже завершённая загрузка: документ, не прошедший проверку, — отказ. */
  const outcome = (row: typeof mediaAssets.$inferSelect): { ok: true } | Fail<DocumentError> =>
    row.kind !== 'audio' && row.status === 'failed'
      ? { ok: false, error: (row.processingError as DocumentError | null) ?? 'not_document' }
      : { ok: true };

  /**
   * Файл собран. Звук встаёт в очередь обработчика (ADR 0008); документ
   * проверяется сразу по содержимому: годный готов, негодный удаляется.
   */
  async function finish(
    row: typeof mediaAssets.$inferSelect,
  ): Promise<{ ok: true } | Fail<DocumentError | 'not_found'>> {
    if (row.kind === 'audio') {
      await db
        .update(mediaAssets)
        .set({ status: 'uploaded', uploadId: null, updatedAt: now() })
        .where(uploading(row.id));
      return { ok: true };
    }
    const checked = await checkDocument(row.sizeBytes, async (start, end) => {
      const part = await storage.get(row.storageKey, `bytes=${start}-${end}`);
      return part ? readLimited(part.body, MAX_CHECK_READ) : null;
    });
    const [decided] = await db
      .update(mediaAssets)
      .set(
        checked.ok
          ? {
              status: 'ready',
              kind: checked.kind,
              mime: DOCUMENT_MIME[checked.kind],
              uploadId: null,
              processingError: null,
              updatedAt: now(),
            }
          : { status: 'failed', processingError: checked.error, uploadId: null, updatedAt: now() },
      )
      .where(uploading(row.id))
      .returning({ id: mediaAssets.id });
    if (!decided) {
      // Судьбу файла уже решил другой запрос (повтор «завершить» после обрыва):
      // его решение и отдаём. Файл не трогаем — его могли признать годным.
      const [current] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, row.id));
      return current ? outcome(current) : { ok: false, error: 'not_found' };
    }
    if (!checked.ok) await storage.delete(row.storageKey);
    return checked.ok ? { ok: true } : checked;
  }

  /**
   * Освободить место под новую загрузку: убрать самые старые брошенные (без новых
   * частей дольше часа). Остановленная и забытая загрузка иначе занимала бы место
   * неделю, а при пяти таких человек не мог бы загрузить ничего. false — живых
   * загрузок уже слишком много.
   */
  async function makeRoom(userId: string): Promise<boolean> {
    const open = await db
      .select({
        id: mediaAssets.id,
        key: mediaAssets.storageKey,
        uploadId: mediaAssets.uploadId,
        updatedAt: mediaAssets.updatedAt,
      })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.createdBy, userId), eq(mediaAssets.status, 'uploading')))
      .orderBy(asc(mediaAssets.updatedAt));
    const excess = open.length - MAX_OPEN_UPLOADS + 1;
    if (excess <= 0) return true;
    const idleBefore = new Date(now().getTime() - IDLE_AFTER_MS);
    const idle = open.filter((o) => o.updatedAt < idleBefore).slice(0, excess);
    if (idle.length < excess) return false;
    for (const o of idle) {
      // строка — только если загрузка так и стоит; часть, пришедшая сейчас, её оживит
      const gone = await db
        .delete(mediaAssets)
        .where(and(uploading(o.id), lt(mediaAssets.updatedAt, idleBefore)))
        .returning({ id: mediaAssets.id });
      if (gone.length === 0) return false;
      try {
        if (o.uploadId) await storage.abortMultipart(o.key, o.uploadId);
        await storage.delete(o.key);
      } catch (error) {
        // строки уже нет; части в хранилище по ключу удалят вручную
        console.error(
          `[media] загрузка ${o.key} не отменена в хранилище: ${(error as Error).name}`,
        );
      }
    }
    return true;
  }

  return {
    async start(
      userId: string,
      input: { name: string; size: number; mime: string; purpose?: UploadPurpose | undefined },
    ): Promise<
      | { ok: true; assetId: string; partSize: number; partCount: number }
      | Fail<
          'empty' | 'too_large' | 'unsupported' | 'old_word' | 'word_macros' | 'too_many_uploads'
        >
    > {
      if (!Number.isSafeInteger(input.size) || input.size <= 0)
        return { ok: false, error: 'empty' };
      let kind: 'audio' | 'pdf' | 'document' = 'audio';
      if (input.purpose === 'document') {
        // по имени — только чтобы сразу отказать; настоящая проверка — по содержимому
        const byName = kindFromName(input.name, input.mime);
        if (byName === 'old_word' || byName === 'word_macros') return { ok: false, error: byName };
        if (!byName) return { ok: false, error: 'unsupported' };
        if (input.size > MAX_DOCUMENT_BYTES) return { ok: false, error: 'too_large' };
        kind = byName;
      } else {
        if (input.size > MAX_AUDIO_BYTES) return { ok: false, error: 'too_large' };
        if (!acceptableMime(input.mime)) return { ok: false, error: 'unsupported' };
      }
      if (!(await makeRoom(userId))) return { ok: false, error: 'too_many_uploads' };
      const id = crypto.randomUUID();
      const storageKey = `uploads/${id}`; // имя файла в ключ не попадает
      const mime =
        kind === 'audio' ? input.mime || 'application/octet-stream' : DOCUMENT_MIME[kind];
      const uploadId = await storage.createMultipart(storageKey, mime);
      await db.insert(mediaAssets).values({
        id,
        kind,
        storageKey,
        mime,
        sizeBytes: input.size,
        status: 'uploading',
        originalName: cleanName(input.name),
        uploadId,
        createdBy: userId,
        createdAt: now(),
        updatedAt: now(),
      });
      return { ok: true, assetId: id, partSize, partCount: partCountOf(input.size) };
    },

    async state(
      userId: string,
      assetId: string,
    ): Promise<
      | {
          ok: true;
          status: (typeof mediaAssets.$inferSelect)['status'];
          size: number;
          partSize: number;
          partCount: number;
          uploadedParts: number[];
        }
      | Fail<'not_found'>
    > {
      const row = await own(userId, assetId);
      if (!row) return { ok: false, error: 'not_found' };
      // так браузер продолжает загрузку после перерыва: она снова жива, иначе пока идёт
      // первая часть (на мобильной связи — минуты), новая загрузка сочла бы её брошенной
      if (row.status === 'uploading') await touch(assetId);
      const uploadedParts =
        row.status === 'uploading' && row.uploadId
          ? (await storage.listParts(row.storageKey, row.uploadId)).map((p) => p.partNumber)
          : [];
      return {
        ok: true,
        status: row.status,
        size: row.sizeBytes,
        partSize,
        partCount: partCountOf(row.sizeBytes),
        uploadedParts,
      };
    },

    async putPart(
      userId: string,
      assetId: string,
      partNumber: number,
      body: Uint8Array,
    ): Promise<{ ok: true } | Fail<'not_found' | 'not_uploading' | 'bad_part' | 'bad_size'>> {
      const row = await own(userId, assetId);
      if (!row) return { ok: false, error: 'not_found' };
      if (row.status !== 'uploading' || !row.uploadId) return { ok: false, error: 'not_uploading' };
      const count = partCountOf(row.sizeBytes);
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > count) {
        return { ok: false, error: 'bad_part' };
      }
      const expected = partNumber < count ? partSize : row.sizeBytes - partSize * (count - 1);
      if (body.byteLength !== expected) return { ok: false, error: 'bad_size' };
      // загрузка жива — отметить до отправки части: иначе, пока часть идёт в
      // хранилище, новая загрузка в другой вкладке сочла бы её брошенной и убрала
      if (!(await touch(assetId))) return { ok: false, error: 'not_uploading' };
      await storage.uploadPart(row.storageKey, row.uploadId, partNumber, body);
      return { ok: true };
    },

    async complete(
      userId: string,
      assetId: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'missing_parts' | DocumentError>> {
      const row = await own(userId, assetId);
      if (!row) return { ok: false, error: 'not_found' };
      // уже завершена; документ, не прошедший проверку, так и остаётся отклонённым
      if (row.status !== 'uploading') return outcome(row);
      if (!row.uploadId) return { ok: false, error: 'missing_parts' };
      // пока файл собирают и проверяют, загрузка жива (см. putPart); строку уже
      // убрали или завершил другой запрос — его итог
      if (!(await touch(assetId))) {
        const [current] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId));
        return current ? outcome(current) : { ok: false, error: 'not_found' };
      }
      const count = partCountOf(row.sizeBytes);
      try {
        const parts = await storage.listParts(row.storageKey, row.uploadId);
        const total = parts.reduce((n, p) => n + p.size, 0);
        if (parts.length !== count || total !== row.sizeBytes) {
          return { ok: false, error: 'missing_parts' };
        }
        await storage.completeMultipart(row.storageKey, row.uploadId, parts);
      } catch (error) {
        // параллельный запрос уже собрал файл — это успех, а не ошибка сервера
        if ((await storage.head(row.storageKey))?.size !== row.sizeBytes) throw error;
      }
      return finish(row);
    },

    async abort(userId: string, assetId: string): Promise<{ ok: true } | Fail<'not_found'>> {
      const row = await own(userId, assetId);
      if (!row || row.status !== 'uploading') return { ok: false, error: 'not_found' };
      if (row.uploadId) await storage.abortMultipart(row.storageKey, row.uploadId);
      await db.delete(mediaAssets).where(eq(mediaAssets.id, assetId));
      return { ok: true };
    },

    /** Брошенные загрузки и ненужные файлы старше 7 дней: освободить место в хранилище. */
    async cleanupStale(): Promise<number> {
      const before = new Date(now().getTime() - STALE_AFTER_MS);
      // брошенные загрузки, файлы, которые не удалось обработать, а также звук и
      // документы, которые загрузили, но так и не поставили в урок или плейлист
      const isStale = and(
        or(
          inArray(mediaAssets.status, ['uploading', 'failed']),
          inArray(mediaAssets.kind, ['pdf', 'document']),
          // звук, который сейчас обрабатывается, ещё в руках обработчика
          and(eq(mediaAssets.kind, 'audio'), ne(mediaAssets.status, 'processing')),
        ),
        lt(mediaAssets.updatedAt, before),
        notExists(
          db
            .select({ one: sql`1` })
            .from(contentItems)
            .where(eq(contentItems.mediaAssetId, mediaAssets.id)),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(attachments)
            .where(eq(attachments.mediaAssetId, mediaAssets.id)),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(collections)
            .where(
              or(
                eq(collections.pdfAssetId, mediaAssets.id),
                eq(collections.coverAssetId, mediaAssets.id),
              ),
            ),
        ),
      );
      const stale = await db
        .select({
          id: mediaAssets.id,
          key: mediaAssets.storageKey,
          playback: mediaAssets.playbackKey,
          uploadId: mediaAssets.uploadId,
        })
        .from(mediaAssets)
        .where(isStale)
        .orderBy(mediaAssets.createdAt);
      let removed = 0;
      for (const s of stale) {
        // Файл могли прикрепить или поставить в урок после выборки. Поэтому строка —
        // сначала под блокировкой, а ссылки на неё проверяются следующим запросом:
        // в READ COMMITTED он видит всё, что записали до блокировки. Кто ставит файл
        // прямо сейчас, держит его строку (проверка внешнего ключа) — такую
        // пропускаем. Без этого ссылка с ON DELETE SET NULL (урок, обложка) молча
        // обнулилась бы, а файл пропал. Файл в хранилище — только когда строки нет.
        const gone = await db
          .transaction(async (tx) => {
            const [free] = await tx
              .select({ id: mediaAssets.id })
              .from(mediaAssets)
              .where(eq(mediaAssets.id, s.id))
              .for('update', { skipLocked: true });
            if (!free) return false;
            const rows = await tx
              .delete(mediaAssets)
              .where(and(eq(mediaAssets.id, s.id), isStale))
              .returning({ id: mediaAssets.id });
            return rows.length > 0;
          })
          .catch((error: unknown) => {
            if (pgCode(error) === '23503') return false;
            throw error;
          });
        if (!gone) continue;
        removed += 1;
        if (s.uploadId) await storage.abortMultipart(s.key, s.uploadId);
        // и у «uploading»: файл мог успеть собраться, а проверка — сорваться
        await storage.delete(s.key);
        if (s.playback) await storage.delete(s.playback);
      }
      return removed;
    },
  };
}

export type MediaUploads = ReturnType<typeof createMediaUploads>;
