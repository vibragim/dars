import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const GONE = '00000000-0000-4000-8000-000000000000';
const setFinished = vi.fn(async (...args: [actor: string, id: string, finished: boolean]) =>
  args[1] === GONE ? ({ ok: false, error: 'not_found' } as const) : ({ ok: true } as const),
);
const guard = vi.fn();
vi.mock('@/server/services', () => ({ studio: () => ({ setFinished }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const call = (id: string, body: unknown) =>
  POST(
    new Request(`http://localhost:3000/api/studio/collections/${id}/finished`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  setFinished.mockClear();
  guard.mockReset();
  guard.mockResolvedValue({ ok: true, user: { userId: 'editor-1', role: 'editor' } });
});

describe('POST /api/studio/collections/[id]/finished', () => {
  it('право content.edit (команда кабинета); отказ проверки — без изменений', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call(ID, { finished: true })).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    expect(setFinished).not.toHaveBeenCalled();
  });

  it('отмечает цикл от имени вошедшего', async () => {
    const res = await call(ID, { finished: true });
    expect(res.status).toBe(200);
    expect(setFinished).toHaveBeenCalledWith('editor-1', ID, true);
    await call(ID, { finished: false });
    expect(setFinished).toHaveBeenLastCalledWith('editor-1', ID, false);
  });

  it('неверный id и неизвестный цикл — 404, неверное тело — 400', async () => {
    expect((await call('abc', { finished: true })).status).toBe(404);
    expect((await call(ID, { finished: 'да' })).status).toBe(400);
    expect((await call(ID, {})).status).toBe(400);
    expect(setFinished).not.toHaveBeenCalled();
    const gone = await call(GONE, { finished: true });
    expect([gone.status, ((await gone.json()) as { error: string }).error]).toEqual([
      404,
      'not_found',
    ]);
  });
});
