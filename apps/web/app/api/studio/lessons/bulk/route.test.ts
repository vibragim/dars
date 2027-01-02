import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';
import { lessonsVersion } from '@/server/lesson-version';

const A = '0193d6f0-1111-7000-8000-000000000001';
const B = '0193d6f0-1111-7000-8000-000000000002';
const ready = [
  { id: A, seen: 'a1' },
  { id: B, seen: 'b1' },
];
const publish = vi.fn(async (_teacher: string, id: string, seen: string) =>
  ready.some((l) => l.id === id && l.seen === seen)
    ? ({ ok: true } as const)
    : ({ ok: false, error: 'changed' } as const),
);
const unpublish = vi.fn(async () => ({ ok: true }) as const);
const guard = vi.fn();
vi.mock('@/server/services', () => ({
  studio: () => ({ publish, unpublish, readyDrafts: async () => ready }),
  trash: () => ({}),
}));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const { POST: publishOne } = await import('../[id]/publish/route');
const request = (body: unknown) =>
  new Request('http://localhost:3000/api/studio/lessons/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  publish.mockClear();
  guard.mockReset();
  guard.mockResolvedValue({ ok: true, user: { userId: 'teacher-1', role: 'teacher' } });
});

describe('публикация уроков: только виденная версия (ADR 0025)', () => {
  it('изменённый урок не показывается, остальные — да', async () => {
    const lessons = [
      { id: A, seen: 'a0' },
      { id: B, seen: 'b1' },
    ];
    const r = await POST(request({ action: 'publish', lessons }));
    expect(await r.json()).toMatchObject({ done: 1, failed: [A], changed: [A] });
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.publish');
  });

  it('«всё готовое»: набор изменился — ничего не публикуем', async () => {
    const r = await POST(request({ action: 'publish_ready', seen: 'другой набор' }));
    expect(r.status).toBe(409);
    expect(publish).not.toHaveBeenCalled();
    const ok = await POST(request({ action: 'publish_ready', seen: lessonsVersion(ready) }));
    expect(await ok.json()).toMatchObject({ done: 2, failed: [], changed: [] });
  });

  it('без версии запрос не принимается; скрыть можно и без неё', async () => {
    expect((await POST(request({ action: 'publish', lessons: [A] }))).status).toBe(400);
    const params = { params: Promise.resolve({ id: A }) };
    expect((await publishOne(request({}), params)).status).toBe(400);
    expect((await publishOne(request({ seen: 'a0' }), params)).status).toBe(409);
    expect((await publishOne(request({ seen: 'a1' }), params)).status).toBe(200);
    const hidden = await POST(request({ action: 'unpublish', lessons: [A, B] }));
    expect(await hidden.json()).toMatchObject({ done: 2 });
  });
});
