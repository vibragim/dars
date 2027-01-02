import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import { acceptCover, fetchCover, loadCover, missingCovers } from './cover-pack';
import { coverKey } from './cover-store';

const YT = 'abcdefghijk';
const RT = '0123456789abcdef0123456789abcdef';
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const online = () =>
  vi.fn(
    async (url: string) => (
      void url,
      new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } })
    ),
  );
const asFetch = (f: unknown) => f as typeof globalThis.fetch;

describe('список недостающих обложек', () => {
  let db: Database;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
    const [user] = await db
      .insert(schema.users)
      .values({ role: 'teacher' })
      .returning({ id: schema.users.id });
    const item = (over: Partial<typeof schema.contentItems.$inferInsert>) => ({
      type: 'lesson' as const,
      format: 'video' as const,
      slug: crypto.randomUUID(),
      title: { ru: 'Урок' },
      createdBy: user!.id,
      ...over,
    });
    await db.insert(schema.contentItems).values([
      item({ source: 'youtube', externalId: YT }),
      item({ source: 'youtube', externalId: 'stored00000' }),
      item({ source: 'youtube', externalId: 'trashed0000', deletedAt: new Date() }),
      item({
        source: 'rutube',
        externalId: RT,
        thumbnailUrl: 'https://pic.rutubelist.ru/video/a.jpg',
      }),
      item({ source: 'vk', externalId: '-1_2', thumbnailUrl: 'https://evil.example/a.jpg' }),
    ]);
  });
  afterAll(async () => stop?.());

  it('обложка из браузера команды: только своему ролику, только картинка, без замены готовой', async () => {
    const storage = createMemoryStorage();
    const error = (e: string) => ({ ok: false, error: e });
    const put = (id: string, bytes = JPEG) => acceptCover(db, storage, id, bytes);
    expect(await put('../../secret')).toEqual(error('not_found'));
    expect(await put('unknown0000')).toEqual(error('not_found'));
    expect(await put('trashed0000')).toEqual(error('not_found'));
    expect(await put(YT, new TextEncoder().encode('<svg onload=alert(1)>'))).toEqual(
      error('bad_cover'),
    );
    expect(await put(YT)).toEqual({ ok: true });
    expect((await missingCovers(db, storage)).map((c) => c.id)).not.toContain(YT);
    expect(await put(YT, Uint8Array.of(0xff, 0xd8, 0xff, 9, 9))).toEqual(error('already'));
  });

  it('без уже сохранённых, удалённых и чужих адресов', async () => {
    const storage = createMemoryStorage();
    await storage.put(coverKey('youtube', 'stored00000'), JPEG, 'image/jpeg');
    const missing = await missingCovers(db, storage);
    expect(missing.sort((a, b) => a.source.localeCompare(b.source))).toEqual([
      { source: 'rutube', id: RT, url: 'https://pic.rutubelist.ru/video/a.jpg' },
      { source: 'youtube', id: YT, url: `https://i.ytimg.com/vi/${YT}/hqdefault.jpg` },
    ]);
  });
});

describe('скачивание и загрузка', () => {
  it('скачанная строка ложится в хранилище без изменений', async () => {
    const storage = createMemoryStorage();
    const line = await fetchCover(JSON.stringify({ source: 'youtube', id: YT }), asFetch(online()));
    expect(await loadCover(line!, storage)).toBe(true);
    expect(storage.objects.get(coverKey('youtube', YT))).toEqual(JPEG);
  });

  it('адрес из списка не уводит на чужой сервер', async () => {
    const fetch = online();
    const evil = 'https://evil.example/a.jpg';
    await fetchCover(JSON.stringify({ source: 'youtube', id: YT, url: evil }), asFetch(fetch));
    expect(
      await fetchCover(JSON.stringify({ source: 'rutube', id: RT, url: evil }), asFetch(fetch)),
    ).toBeNull();
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      `https://i.ytimg.com/vi/${YT}/hqdefault.jpg`,
    ]);
  });

  it('неподходящие строки не попадают в хранилище', async () => {
    const storage = createMemoryStorage();
    const big = new Uint8Array(600 * 1024);
    big.set(JPEG);
    const bad = [
      'не JSON',
      'null',
      JSON.stringify({ source: 'youtube', id: YT }),
      JSON.stringify({ source: 'youtube', id: '../../x', data: base64(JPEG) }),
      JSON.stringify({ source: 'other', id: YT, data: base64(JPEG) }),
      JSON.stringify({ source: 'youtube', id: YT, data: Buffer.from('<svg>').toString('base64') }),
      JSON.stringify({ source: 'youtube', id: YT, data: base64(big) }),
    ];
    for (const line of bad) expect(await loadCover(line, storage), line.slice(0, 80)).toBe(false);
    expect(storage.objects.size).toBe(0);
  });
});
