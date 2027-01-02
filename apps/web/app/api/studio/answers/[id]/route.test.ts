import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const updateAnswer = vi.fn();
const guard = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ updateAnswer }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { PATCH } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const call = (body: unknown, id = ID) =>
  PATCH(
    new Request(`http://localhost:3000/api/studio/answers/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  updateAnswer.mockReset();
  updateAnswer.mockResolvedValue({ ok: true, number: 5 });
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true },
  });
});

describe('PATCH /api/studio/answers/[id]', () => {
  it('право question.answer (только преподаватель)', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call({ body: 'Новый ответ.' })).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'question.answer');
    expect(updateAnswer).not.toHaveBeenCalled();
  });

  it('меняет только присланные поля; снять с публикации — visibility: private', async () => {
    expect(await (await call({ visibility: 'private' })).json()).toEqual({ ok: true, number: 5 });
    expect(updateAnswer).toHaveBeenCalledWith(
      { userId: 'teacher-1', role: 'teacher' },
      ID,
      { visibility: 'private' },
      {},
    );
    await call({ body: 'Текст.', questionText: 'Вопрос', topicId: null });
    expect(updateAnswer).toHaveBeenLastCalledWith(
      expect.anything(),
      ID,
      { body: 'Текст.', questionText: 'Вопрос', topicId: null },
      {},
    );
    const seen = '2026-12-24T10:00:00.000Z';
    await call({ body: 'Текст.', seen });
    expect(updateAnswer).toHaveBeenLastCalledWith(
      expect.anything(),
      ID,
      { body: 'Текст.' },
      { seen: new Date(seen) },
    );
    // одна версия без правки — нечего сохранять
    expect((await call({ seen })).status).toBe(400);
  });

  it('пустая правка, неверный id и ошибки сервиса', async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ body: 'x' }, 'abc')).status).toBe(404);
    expect(updateAnswer).not.toHaveBeenCalled();
    updateAnswer.mockResolvedValueOnce({ ok: false, error: 'not_found' });
    expect((await call({ body: 'x' })).status).toBe(404);
    updateAnswer.mockResolvedValueOnce({ ok: false, error: 'bad_answer' });
    expect((await call({ body: ' ' })).status).toBe(400);
  });
});
