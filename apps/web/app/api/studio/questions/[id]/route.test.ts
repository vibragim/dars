import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const service = {
  answer: vi.fn(),
  link: vi.fn(),
  unlink: vi.fn(),
  setStatus: vi.fn(),
};
const guard = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => service }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const ID = '4b3f1c9e-2a7d-4e8b-b1c6-9d0e5f7a3b21';
const TEACHER = { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true };
const ACTOR = { userId: 'teacher-1', role: 'teacher' };
const call = (body: unknown, id = ID) =>
  POST(
    new Request(`http://localhost:3000/api/studio/questions/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  for (const fn of Object.values(service)) {
    fn.mockReset();
    fn.mockResolvedValue({ ok: true });
  }
  guard.mockReset();
  guard.mockResolvedValue({ ok: true, user: TEACHER });
});

describe('POST /api/studio/questions/[id]', () => {
  it('входящие — право question.moderate; отказ проверки — без действий', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call({ action: 'reject' })).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'question.moderate');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('ответ публично или лично — от имени вошедшего; сервис сам проверяет question.answer', async () => {
    service.answer.mockResolvedValueOnce({ ok: true, answerId: 'a1', number: 7 });
    const res = await call({
      action: 'answer',
      visibility: 'public',
      body: 'Ответ.',
      questionText: 'Вопрос для читателей',
      topicId: null,
    });
    expect(await res.json()).toEqual({ ok: true, answerId: 'a1', number: 7 });
    expect(service.answer).toHaveBeenCalledWith(ACTOR, ID, {
      visibility: 'public',
      body: 'Ответ.',
      questionText: 'Вопрос для читателей',
      topicId: null,
    });
    // модератор дошёл до обработчика (у него question.moderate), но отвечать не может
    service.answer.mockResolvedValueOnce({ ok: false, error: 'forbidden' });
    expect((await call({ action: 'answer', visibility: 'private', body: 'x' })).status).toBe(403);
  });

  it('связать, отвязать, отклонить, вернуть', async () => {
    await call({ action: 'link', number: 12 });
    expect(service.link).toHaveBeenCalledWith(ACTOR, ID, 12);
    await call({ action: 'unlink' });
    expect(service.unlink).toHaveBeenCalledWith(ACTOR, ID);
    await call({ action: 'reject' });
    expect(service.setStatus).toHaveBeenLastCalledWith(ACTOR, ID, 'rejected');
    await call({ action: 'restore' });
    expect(service.setStatus).toHaveBeenLastCalledWith(ACTOR, ID, 'new');
  });

  it('коды ошибок сервиса — в статусы HTTP', async () => {
    const cases = [
      ['not_found', 404],
      ['changed', 409],
      ['answer_not_found', 404],
      ['private_answer', 409],
      ['bad_answer', 400],
      ['bad_question_text', 400],
      ['bad_topic', 400],
    ] as const;
    for (const [code, status] of cases) {
      service.link.mockResolvedValueOnce({ ok: false, error: code });
      const res = await call({ action: 'link', number: 1 });
      expect([code, res.status]).toEqual([code, status]);
    }
  });

  it('неверный id и неверное тело — без вызова сервиса', async () => {
    expect((await call({ action: 'reject' }, 'abc')).status).toBe(404);
    expect((await call({ action: 'delete' })).status).toBe(400);
    expect((await call({ action: 'link', number: 0 })).status).toBe(400);
    expect((await call({ action: 'answer', visibility: 'all', body: 'x' })).status).toBe(400);
    expect(
      (await call({ action: 'answer', visibility: 'public', body: 'x', topicId: 'z' })).status,
    ).toBe(400);
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });
});
