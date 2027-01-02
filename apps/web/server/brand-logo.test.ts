import { describe, expect, it } from 'vitest';
import { SETTING_SCHEMAS } from '@it/db';
import { BRAND_FILE_NAMES, BRAND_FILES, siteAssets, type BrandFile } from '../lib/site-assets';
import { createMemoryStorage } from '../test/memory-storage';
import { isSquarePng, MAX_LOGO_FILE, parseBrandPath, storeLogo } from './brand-logo';

function png(w: number, h = w, size = 100): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  v.setUint32(12, 0x49484452);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
}
const set = (over: Partial<Record<BrandFile, Uint8Array>> = {}) =>
  ({
    ...Object.fromEntries(BRAND_FILE_NAMES.map((n) => [n, png(BRAND_FILES[n])])),
    ...over,
  }) as Record<BrandFile, Uint8Array>;

describe('логотип из кабинета', () => {
  it('сохраняет набор, адрес подходит настройке site.assets', async () => {
    const storage = createMemoryStorage();
    const r = await storeLogo(storage, set());
    if (!r.ok) throw new Error('не сохранился');
    expect(SETTING_SCHEMAS['site.assets'].safeParse(r.assets).success).toBe(true);
    const id = r.assets.split('/').at(-1)!;
    expect([...storage.objects.keys()].sort()).toEqual(
      BRAND_FILE_NAMES.map((n) => `brand/${id}/${n}`).sort(),
    );
    expect(siteAssets(r.assets)).toEqual({
      mark: `${r.assets}/icon-192.png`,
      svg: null,
      apple: `${r.assets}/apple-touch-icon.png`,
    });
    expect(siteAssets('/site/demo').mark).toBe('/site/demo/mark.svg');
  });

  it('не PNG, не тот размер или слишком большой — ничего не сохраняет', async () => {
    const storage = createMemoryStorage();
    for (const bad of [
      new TextEncoder().encode(`<svg onload="alert(1)">${' '.repeat(100)}</svg>`),
      png(500),
      png(192, 100),
      png(192, 192, MAX_LOGO_FILE + 1),
      new Uint8Array(),
    ]) {
      expect(await storeLogo(storage, set({ 'icon-192.png': bad }))).toEqual({
        ok: false,
        error: 'bad_logo',
      });
    }
    expect(storage.objects.size).toBe(0);
  });

  it('PNG читается и со сдвигом внутри буфера', () => {
    const wide = new Uint8Array(120);
    wide.set(png(192), 20);
    expect(isSquarePng(wide.subarray(20), 192)).toBe(true);
  });

  it('путь к файлу — только известные имена и UUID', () => {
    const id = crypto.randomUUID();
    expect(parseBrandPath(id, 'icon-192.png')).toBe(`brand/${id}/icon-192.png`);
    for (const [a, b] of [
      ['..', 'icon-192.png'],
      [id, '../x'],
      [id, 'toString'],
    ])
      expect(parseBrandPath(a!, b!)).toBeNull();
  });
});
