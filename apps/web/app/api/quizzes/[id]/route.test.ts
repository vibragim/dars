import { beforeEach, describe, expect, it, vi } from 'vitest';

const submit = vi.fn();
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ quizzes: () => ({ submit }) }));
vi.mock('@/server/auth/guard', () => ({
  requirePermission: (permission: string) => requirePermission(permission),
}));
vi.mock('@/server/auth/route-helpers', async () => {
  const { error, isSameOrigin } = await import('@/server/http');
  return {
    rejectCrossSite: (r: Request) =>
      isSameOrigin(r, 'http://localhost:3000') ? null : error(403, 'forbidden_origin'),
  };
});

const { POST } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-00000000000a';
const Q = '0193d6f0-2222-7000-8000-00000000000b';
const O = '0193d6f0-4444-7000-8000-00000000000d';
const USER = {
  userId: '0193d6f0-3333-7000-8000-00000000000c',
  role: 'listener',
  mfaSatisfied: true,
};
const ANSWERS = [{ questionId: Q, optionIds: [O] }];
const call = (body: unknown, opts: { id?: string; origin?: string } = {}) =>
  POST(
    new Request(`http://localhost:3000/api/quizzes/${opts.id ?? ID}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: opts.origin ?? 'http://localhost:3000',
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: opts.id ?? ID }) },
  );

beforeEach(() => {
  submit.mockReset();
  submit.mockResolvedValue({ ok: true, result: { score: 1, total: 1 } });
  requirePermission.mockReset();
  requirePermission.mockResolvedValue({ ok: true, user: USER });
});

describe('POST /api/quizzes/[id]', () => {
  it('право quiz.take; гость и чужой сайт — без попытки', async () => {
    requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ ok: false }, { status: 401 }),
    });
    expect((await call({ answers: ANSWERS })).status).toBe(401);
    expect(requirePermission).toHaveBeenCalledWith('quiz.take');
    expect((await call({ answers: ANSWERS }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(submit).not.toHaveBeenCalled();
  });

  it('попытка — от имени вошедшего; в ответе итоги', async () => {
    const res = await call({ answers: ANSWERS });
    expect(await res.json()).toEqual({ ok: true, result: { score: 1, total: 1 } });
    expect(submit).toHaveBeenCalledWith({ userId: USER.userId, role: 'listener' }, ID, ANSWERS);
  });

  it('неверное тело — 400 без вызова сервиса', async () => {
    expect((await call({ answers: [{ questionId: 'x', optionIds: [O] }] })).status).toBe(400);
    expect(
      (await call({ answers: [{ questionId: Q, optionIds: Array.from({ length: 7 }, () => O) }] }))
        .status,
    ).toBe(400);
    expect((await call({ answers: Array.from({ length: 51 }, () => ANSWERS[0]) })).status).toBe(
      400,
    );
    expect(submit).not.toHaveBeenCalled();
  });

  it('причины отказа — свои коды; без почты — 403 verify_email', async () => {
    for (const [code, status] of [
      ['forbidden', 403],
      ['verify_email', 403],
      ['module_off', 404],
      ['not_found', 404],
      ['incomplete', 400],
      ['bad_answer', 400],
    ] as const) {
      submit.mockResolvedValueOnce({ ok: false, error: code });
      const res = await call({ answers: ANSWERS });
      expect([code, res.status, (await res.json()).error]).toEqual([code, status, code]);
    }
    submit.mockResolvedValueOnce({ ok: false, error: 'too_many', retryAfterSec: 30 });
    const res = await call({ answers: ANSWERS });
    expect([res.status, res.headers.get('Retry-After')]).toEqual([429, '30']);
  });
});
