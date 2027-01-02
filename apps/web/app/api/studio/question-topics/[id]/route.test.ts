import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const renameTopic = vi.fn();
const deleteTopic = vi.fn();
const guard = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ renameTopic, deleteTopic }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { PATCH, DELETE } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const request = (method: string, body?: unknown) =>
  new Request(`http://localhost:3000/api/studio/question-topics/${ID}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const fn of [renameTopic, deleteTopic]) {
    fn.mockReset();
    fn.mockResolvedValue({ ok: true });
  }
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true },
  });
});

describe('/api/studio/question-topics/[id]', () => {
  it('переименовать и удалить — право question.answer', async () => {
    expect((await PATCH(request('PATCH', { title: 'Пост' }), ctx())).status).toBe(200);
    expect(renameTopic).toHaveBeenCalledWith({ userId: 'teacher-1', role: 'teacher' }, ID, 'Пост');
    expect((await DELETE(request('DELETE'), ctx())).status).toBe(200);
    expect(deleteTopic).toHaveBeenCalledWith({ userId: 'teacher-1', role: 'teacher' }, ID);
    expect(guard.mock.calls.map((c) => c[1])).toEqual(['question.answer', 'question.answer']);
  });

  it('неизвестная тема и неверный id — 404', async () => {
    deleteTopic.mockResolvedValueOnce({ ok: false, error: 'not_found' });
    expect((await DELETE(request('DELETE'), ctx())).status).toBe(404);
    expect((await PATCH(request('PATCH', { title: 'x' }), ctx('abc'))).status).toBe(404);
    expect(renameTopic).not.toHaveBeenCalled();
  });
});
