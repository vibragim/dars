import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { ObjectStorage } from './storage';

const { mediaAssets } = schema;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Своя обложка урока или плейлиста: JPEG, который подготовил браузер (lib/cover-image). */
export const COVER = { width: 960, height: 540, maxBytes: 1024 * 1024 } as const;

/** JPEG нужного размера: подпись и стороны из заголовка кадра (SOF). */
export function isJpeg(bytes: Uint8Array, width: number, height: number): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 9 < bytes.byteLength) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1]!;
    // SOF0–SOF15, кроме DHT (C4), JPG (C8) и DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return view.getUint16(at + 5) === height && view.getUint16(at + 7) === width;
    }
    at += 2 + view.getUint16(at + 2);
  }
  return false;
}

export const isCover = (bytes: Uint8Array) =>
  bytes.byteLength <= COVER.maxBytes && isJpeg(bytes, COVER.width, COVER.height);

export type NewCover = { id: string; key: string; bytes: number };

/** Положить картинку в хранилище — до записи в базу. */
export async function storeCover(storage: ObjectStorage, bytes: Uint8Array): Promise<NewCover> {
  const id = crypto.randomUUID();
  const key = `covers/${id}.jpg`;
  const dir = await mkdtemp(join(tmpdir(), 'cover-'));
  try {
    const path = join(dir, 'cover.jpg');
    await writeFile(path, bytes);
    await storage.uploadFile(key, path, 'image/jpeg');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { id, key, bytes: bytes.byteLength };
}

export async function insertCover(tx: Tx, cover: NewCover, userId: string): Promise<void> {
  await tx.insert(mediaAssets).values({
    id: cover.id,
    kind: 'image',
    status: 'ready',
    storageKey: cover.key,
    mime: 'image/jpeg',
    sizeBytes: cover.bytes,
    width: COVER.width,
    height: COVER.height,
    createdBy: userId,
  });
}

/** Убрать запись о прежней обложке; вернуть её файл — его удаляют после записи в базу. */
export async function deleteCover(
  tx: Pick<Database, 'delete'>,
  id: string | null,
): Promise<string | null> {
  if (!id) return null;
  const [old] = await tx
    .delete(mediaAssets)
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.kind, 'image')))
    .returning({ key: mediaAssets.storageKey });
  return old?.key ?? null;
}

/** Лишний файл обложки: сбой хранилища не должен портить уже сохранённое. */
export async function dropCoverFile(storage: ObjectStorage, key: string | null): Promise<void> {
  if (!key) return;
  await storage.delete(key).catch((error: unknown) => {
    console.error(`[cover] файл ${key} не удалён: ${(error as Error).name}`);
  });
}
