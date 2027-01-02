import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Listened } from '@/server/library';

const resume = vi.fn(async (history: readonly Listened[], limit: number) => [{ history, limit }]);
const block = vi.fn(async (): Promise<{ title: null; itemLimit: number } | null> => ({
  title: null,
  itemLimit: 6,
}));
vi.mock('@/server/services', () => ({ library: () => ({ resume }) }));
vi.mock('@/server/site-config', () => ({ getHomeBlock: () => block() }));
vi.mock('@/server/auth/route-helpers', async () => {
  const { error, isSameOrigin } = await import('@/server/http');
  return {
    rejectCrossSite: (r: Request) =>
      isSameOrigin(r, 'http://localhost:3000') ? null : error(403, 'forbidden_origin'),
  };
});

const { POST } = await import('./route');
const call = (body: unknown, origin = 'http://localhost:3000') =>
  POST(
    new Request('http://localhost:3000/api/library/continue', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    }),
  );
type Body = { ok: boolean; error?: string; items: Array<{ history: Listened[]; limit: number }> };

beforeEach(() => {
  resume.mockClear();
  block.mockClear();
});

describe('POST /api/library/continue', () => {
  it('история гостя: по порядку, без повторов и чужих строк; число карточек — из конструктора', async () => {
    block.mockResolvedValueOnce({ title: null, itemLimit: 4 });
    const res = await call({
      history: [
        { slug: 'b', done: false },
        { slug: 'a', done: true },
        { slug: 'b', done: true },
        { slug: 'Плохой', done: false },
        { slug: 'a b', done: false },
        { slug: 'kakhf-surat-KAHF_0003-x', done: false },
        { slug: 'x'.repeat(201), done: false },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(((await res.json()) as Body).items[0]).toEqual({
      history: [
        { slug: 'b', completed: false, positionSec: 0 },
        { slug: 'a', completed: true, positionSec: 0 },
        { slug: 'kakhf-surat-KAHF_0003-x', completed: false, positionSec: 0 },
      ],
      limit: 4,
    });
  });

  it('до 300 записей; битые записи пропускаются; пустая история и выключенный блок не ходят в базу', async () => {
    const many = Array.from({ length: 301 }, (_, i) => ({ slug: `l${i}`, done: true }));
    const body = (await (await call({ history: many })).json()) as Body;
    expect(body.items[0]!.history).toHaveLength(300);
    expect(body.items[0]!.history.at(-1)!.slug).toBe('l299');
    const mixed = (await (
      await call({
        history: [
          { slug: 'a', done: 'да' },
          { slug: 'x'.repeat(5000), done: true },
          7,
          { slug: 'b', done: false },
        ],
      })
    ).json()) as Body;
    expect(mixed.items[0]!.history).toEqual([{ slug: 'b', completed: false, positionSec: 0 }]);
    resume.mockClear();
    expect(((await (await call({ history: [] })).json()) as Body).items).toEqual([]);
    block.mockResolvedValueOnce(null);
    expect(
      ((await (await call({ history: [{ slug: 'a', done: false }] })).json()) as Body).items,
    ).toEqual([]);
    expect(resume).not.toHaveBeenCalled();
  });

  it('чужой сайт — 403, неверное тело — 400', async () => {
    expect((await call({ history: [] }, 'https://evil.example')).status).toBe(403);
    expect((await call({ history: 'a,b' })).status).toBe(400);
    expect(resume).not.toHaveBeenCalled();
  });
});
