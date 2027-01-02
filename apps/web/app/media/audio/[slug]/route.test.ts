import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '@/test/memory-storage';

type Audio = { key: string; published: boolean; durationSec: number | null };
const published = new Map<string, Audio>();
const drafts = new Map<string, Audio>();
const audioFile = vi.fn(async (slug: string, opts: { preview?: boolean } = {}) =>
  opts.preview ? (published.get(slug) ?? drafts.get(slug) ?? null) : (published.get(slug) ?? null),
);
const storage = createMemoryStorage();
let user: { role: string; mfaSatisfied: boolean } | null = null;
vi.mock('@/server/services', () => ({ library: () => ({ audioFile }), storage: () => storage }));
vi.mock('@/server/auth/cookies', () => ({ currentUser: async () => user }));

const { GET } = await import('./route');
const get = (slug: string, init: { range?: string; query?: string } = {}) =>
  GET(
    new Request(`http://localhost:3000/media/audio/${slug}${init.query ?? ''}`, {
      headers: init.range ? { range: init.range } : {},
    }),
    { params: Promise.resolve({ slug }) },
  );

beforeEach(() => {
  user = null;
  published.clear();
  drafts.clear();
  storage.objects.set(
    'media/a/listen.m4a',
    new Uint8Array(100).map((_, i) => i),
  );
  published.set('urok-1', { key: 'media/a/listen.m4a', published: true, durationSec: 60 });
  drafts.set('chernovik', { key: 'media/a/listen.m4a', published: false, durationSec: 60 });
});

describe('GET /media/audio/[slug]', () => {
  it('опубликованный урок: файл целиком, перемотка по Range, «Скачать»', async () => {
    const res = await get('urok-1');
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'audio/mp4',
      'content-length': '100',
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
    });
    expect(res.headers.get('content-disposition')).toBeNull();
    const part = await get('urok-1', { range: 'bytes=10-19' });
    expect([
      part.status,
      part.headers.get('content-range'),
      part.headers.get('content-length'),
    ]).toEqual([206, 'bytes 10-19/100', '10']);
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    const tail = await get('urok-1', { range: 'bytes=-5' });
    expect(tail.headers.get('content-range')).toBe('bytes 95-99/100');
    expect((await get('urok-1', { range: 'bytes=50-10' })).status).toBe(416);
    expect((await get('urok-1', { query: '?download=1' })).headers.get('content-disposition')).toBe(
      'attachment; filename="urok-1.m4a"',
    );
  });

  it('плееру — кусками, чтобы пауза не держала хранилище; скачиванию — всё', async () => {
    const big = new Uint8Array(5 * 1024 * 1024).fill(7);
    storage.objects.set('media/a/listen.m4a', big);
    const chunk = 2 * 1024 * 1024;
    const first = await get('urok-1', { range: 'bytes=0-' });
    expect([first.status, first.headers.get('content-range')]).toEqual([
      206,
      `bytes 0-${chunk - 1}/${big.length}`,
    ]);
    expect((await first.arrayBuffer()).byteLength).toBe(chunk);
    const last = await get('urok-1', { range: `bytes=${chunk * 2}-` });
    expect(last.headers.get('content-range')).toBe(
      `bytes ${chunk * 2}-${big.length - 1}/${big.length}`,
    );
    // докачка прерванного скачивания не должна закончиться на куске
    const rest = await get('urok-1', { range: 'bytes=10-', query: '?download=1' });
    expect(rest.headers.get('content-range')).toBe(`bytes 10-${big.length - 1}/${big.length}`);
  });

  it('черновик слышит только команда, без кэша', async () => {
    expect((await get('chernovik')).status).toBe(404);
    user = { role: 'editor', mfaSatisfied: true };
    const res = await get('chernovik');
    expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'private, no-store']);
  });
});
