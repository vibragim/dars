import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const GONE = '00000000-0000-4000-8000-000000000000';
const CHANGED = '00000000-0000-4000-8000-000000000002';
const verify = vi.fn(async (...args: [teacher: string, id: string, seen: Date]) =>
  args[1] === GONE
    ? ({ ok: false, error: 'not_found' } as const)
    : args[1] === CHANGED
      ? ({ ok: false, error: 'changed' } as const)
      : ({ ok: true } as const),
);
const guard = vi.fn();
vi.mock('@/server/services', () => ({ attachments: () => ({ verify }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const SEEN = '2026-12-23T10:00:00.123Z';
const call = (id: string, body: unknown = { seen: SEEN }) =>
  POST(
    new Request(`http://localhost:3000/api/studio/attachments/${id}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  verify.mockClear();
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true },
  });
});

describe('POST /api/studio/attachments/[id]/verify', () => {
  it('подтверждает только преподаватель (право content.publish)', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call(ID)).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.publish');
    expect(verify).not.toHaveBeenCalled();
    expect((await call(ID)).status).toBe(200);
    expect(verify).toHaveBeenCalledWith('teacher-1', ID, new Date(SEEN));
  });

  it('подтверждается версия, которую видел преподаватель: без неё — 400, изменённый файл — 409', async () => {
    for (const body of [{}, { seen: 'вчера' }, { seen: SEEN, extra: 1 }]) {
      expect((await call(ID, body)).status).toBe(400);
    }
    expect(verify).not.toHaveBeenCalled();
    const res = await call(CHANGED);
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'changed']);
  });

  it('неверный id и неизвестный материал — 404', async () => {
    expect((await call('abc')).status).toBe(404);
    expect((await call(GONE)).status).toBe(404);
  });
});
