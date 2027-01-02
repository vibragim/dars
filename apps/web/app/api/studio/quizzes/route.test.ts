import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const service = {
  create: vi.fn(),
  update: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  remove: vi.fn(),
};
const guard = vi.fn();
vi.mock('@/server/services', () => ({ quizzes: () => service }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: unknown) => guard(request, permission),
}));

const collection = await import('./route');
const item = await import('./[id]/route');
const ID = '0193d6f0-1111-7000-8000-00000000000a';
const HELPER = { userId: 'assistant-1', role: 'assistant', mfaSatisfied: true };
const QUIZ = {
  title: 'Урок 1',
  intro: null,
  place: null,
  questions: [
    {
      text: 'Месяц поста?',
      explanation: null,
      options: [
        { text: 'Рамадан', correct: true },
        { text: 'Шаабан', correct: false },
      ],
    },
  ],
};
const request = (method: string, body?: unknown) =>
  new Request(`http://localhost:3000/api/studio/quizzes/${ID}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = { params: Promise.resolve({ id: ID }) };
const SEEN = '2026-12-24T10:00:00.123Z';

beforeEach(() => {
  for (const fn of Object.values(service)) {
    fn.mockReset();
    fn.mockResolvedValue({ ok: true });
  }
  guard.mockReset();
  guard.mockResolvedValue({ ok: true, user: HELPER });
});

describe('/api/studio/quizzes', () => {
  it('вход — quiz.create; отказ проверки — без действий', async () => {
    guard.mockResolvedValue({ ok: false, response: Response.json({}, { status: 401 }) });
    expect((await collection.POST(request('POST', { quiz: QUIZ, publish: false }))).status).toBe(
      401,
    );
    expect((await item.PATCH(request('PATCH', QUIZ), ctx)).status).toBe(401);
    expect((await item.POST(request('POST', { action: 'publish', seen: SEEN }), ctx)).status).toBe(
      401,
    );
    expect((await item.DELETE(request('DELETE'), ctx)).status).toBe(401);
    for (const call of guard.mock.calls) expect(call[1]).toBe('quiz.create');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('создание и действия — от имени вошедшего; публикацию проверяет сервис', async () => {
    service.create.mockResolvedValueOnce({ ok: true, id: ID });
    expect(
      await (await collection.POST(request('POST', { quiz: QUIZ, publish: false }))).json(),
    ).toEqual({ ok: true, id: ID });
    const actor = { userId: 'assistant-1', role: 'assistant' };
    expect(service.create).toHaveBeenCalledWith(actor, QUIZ, { publish: false });
    service.publish.mockResolvedValueOnce({ ok: false, error: 'forbidden' });
    expect((await item.POST(request('POST', { action: 'publish', seen: SEEN }), ctx)).status).toBe(
      403,
    );
    // публикуется версия, которую видел преподаватель; пока он смотрел, черновик правили — 409
    expect(service.publish).toHaveBeenCalledWith(actor, ID, new Date(SEEN));
    service.publish.mockResolvedValueOnce({ ok: false, error: 'changed' });
    expect((await item.POST(request('POST', { action: 'publish', seen: SEEN }), ctx)).status).toBe(
      409,
    );
    // без версии — не дойдёт до сервиса
    expect((await item.POST(request('POST', { action: 'publish' }), ctx)).status).toBe(400);
    expect(service.publish).toHaveBeenCalledTimes(2);
    // правка и «сохранить и опубликовать» — одна транзакция в сервисе
    await item.PATCH(request('PATCH', QUIZ), ctx);
    await item.PATCH(request('PATCH', { ...QUIZ, publish: true }), ctx);
    expect(service.update).toHaveBeenNthCalledWith(1, actor, ID, QUIZ, { publish: false });
    expect(service.update).toHaveBeenNthCalledWith(2, actor, ID, QUIZ, { publish: true });
  });

  it('ошибка в вопросе — номер вопроса и варианта для формы', async () => {
    service.update.mockResolvedValueOnce({
      ok: false,
      error: 'invalid',
      field: 'option',
      question: 2,
      option: 1,
      reason: 'empty',
    });
    const res = await item.PATCH(request('PATCH', QUIZ), ctx);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field: 'option', question: 2, option: 1 });
    service.update.mockResolvedValueOnce({ ok: false, error: 'structure_locked' });
    expect((await item.PATCH(request('PATCH', QUIZ), ctx)).status).toBe(409);
    service.unpublish.mockResolvedValueOnce({ ok: false, error: 'has_attempts' });
    expect((await item.POST(request('POST', { action: 'unpublish' }), ctx)).status).toBe(409);
  });
});
