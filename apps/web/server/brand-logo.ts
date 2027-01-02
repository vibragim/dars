import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAND_FILE_NAMES, BRAND_FILES, BRAND_PREFIX, type BrandFile } from '@/lib/site-assets';
import type { ObjectStorage } from './storage';

/** Логотип из кабинета: браузер готовит квадратные PNG, здесь — проверка и хранение. */

export const MAX_LOGO_FILE = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** PNG нужного размера: подпись, первый блок IHDR и стороны из него. */
export function isSquarePng(bytes: Uint8Array, side: number): boolean {
  if (bytes.byteLength < 33 || PNG.some((b, i) => bytes[i] !== b)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (
    view.getUint32(12) === 0x49484452 && view.getUint32(16) === side && view.getUint32(20) === side
  );
}

export const brandKey = (id: string, file: BrandFile) => `brand/${id}/${file}`;

export function parseBrandPath(id: string, file: string): string | null {
  return UUID.test(id) && Object.hasOwn(BRAND_FILES, file) ? brandKey(id, file as BrandFile) : null;
}

/**
 * Сохраняет набор иконок под новым адресом. Прежний логотип не удаляется:
 * к нему можно вернуться из истории изменений.
 */
export async function storeLogo(
  storage: ObjectStorage,
  files: Record<BrandFile, Uint8Array>,
): Promise<{ ok: true; assets: string } | { ok: false; error: 'bad_logo' }> {
  for (const name of BRAND_FILE_NAMES) {
    const bytes = files[name];
    if (bytes.byteLength > MAX_LOGO_FILE || !isSquarePng(bytes, BRAND_FILES[name])) {
      return { ok: false, error: 'bad_logo' };
    }
  }
  const id = crypto.randomUUID();
  const dir = await mkdtemp(join(tmpdir(), 'logo-'));
  try {
    for (const name of BRAND_FILE_NAMES) {
      const path = join(dir, name);
      await writeFile(path, files[name]);
      await storage.uploadFile(brandKey(id, name), path, 'image/png');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { ok: true, assets: `${BRAND_PREFIX}${id}` };
}
