import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const createTopic = vi.fn();
const guard = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ createTopic }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const call = (body: unknown) =>
  POST(
    new Request('http://localhost:3000/api/studio/question-topics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  createTopic.mockReset();
  createTopic.mockResolvedValue({ ok: true, id: 't1' });
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true },
  });
});

describe('POST /api/studio/question-topics', () => {
  it('новая тема — право question.answer', async () => {
    expect(await (await call({ title: 'Намаз' })).json()).toEqual({ ok: true, id: 't1' });
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'question.answer');
    expect(createTopic).toHaveBeenCalledWith({ userId: 'teacher-1', role: 'teacher' }, 'Намаз');
  });

  it('неверное тело — 400; пустое название — 400 от сервиса', async () => {
    expect((await call({ title: 5 })).status).toBe(400);
    expect(createTopic).not.toHaveBeenCalled();
    createTopic.mockResolvedValueOnce({ ok: false, error: 'bad_title' });
    expect((await call({ title: ' ' })).status).toBe(400);
  });
});
