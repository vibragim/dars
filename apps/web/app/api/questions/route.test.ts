import { beforeEach, describe, expect, it, vi } from 'vitest';

const ask = vi.fn();
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ ask }) }));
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
const USER = {
  userId: '0193d6f0-1111-7000-8000-00000000000a',
  role: 'listener',
  mfaSatisfied: true,
};
const call = (body: unknown, origin = 'http://localhost:3000') =>
  POST(
    new Request('http://localhost:3000/api/questions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  ask.mockReset();
  ask.mockResolvedValue({ ok: true, id: '4b3f1c9e-2a7d-4e8b-b1c6-9d0e5f7a3b21' });
  requirePermission.mockReset();
  requirePermission.mockResolvedValue({ ok: true, user: USER });
});

describe('POST /api/questions', () => {
  it('право question.ask; гость и чужой сайт — без вопроса', async () => {
    requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ ok: false }, { status: 401 }),
    });
    expect((await call({ text: 'Вопрос', notify: true })).status).toBe(401);
    expect(requirePermission).toHaveBeenCalledWith('question.ask');
    expect((await call({ text: 'Вопрос', notify: true }, 'https://evil.example')).status).toBe(403);
    expect(ask).not.toHaveBeenCalled();
  });

  it('вопрос — от имени вошедшего; в ответе нет ни id вопроса, ни id автора', async () => {
    const res = await call({ text: 'Можно ли читать Коран с телефона?', notify: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(ask).toHaveBeenCalledWith(
      { userId: USER.userId, role: 'listener' },
      'Можно ли читать Коран с телефона?',
      { notify: false },
    );
  });

  it('член команды без кода из приложения спрашивает как слушатель', async () => {
    requirePermission.mockResolvedValueOnce({
      ok: true,
      user: { ...USER, role: 'teacher', mfaSatisfied: false },
    });
    await call({ text: 'Вопрос от преподавателя себе', notify: true });
    expect(ask.mock.calls[0]?.[0]).toEqual({ userId: USER.userId, role: 'listener' });
  });

  it('неверное тело — 400 без вызова сервиса', async () => {
    expect((await call({ text: 'Вопрос' })).status).toBe(400);
    expect((await call({ text: 1, notify: true })).status).toBe(400);
    expect((await call({ text: 'я'.repeat(8001), notify: true })).status).toBe(400);
    expect(ask).not.toHaveBeenCalled();
  });

  it('причины отказа — свои коды; при частых вопросах — Retry-After', async () => {
    const cases = [
      ['too_short', 400],
      ['too_long', 400],
      ['unverified', 403],
      ['closed', 409],
      ['module_off', 404],
      ['not_configured', 503],
    ] as const;
    for (const [code, status] of cases) {
      ask.mockResolvedValueOnce({ ok: false, error: code });
      const res = await call({ text: 'Вопрос', notify: true });
      expect([code, res.status, ((await res.json()) as { error: string }).error]).toEqual([
        code,
        status,
        code,
      ]);
    }
    ask.mockResolvedValueOnce({ ok: false, error: 'too_many', retryAfterSec: 120 });
    const res = await call({ text: 'Вопрос', notify: true });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('120');
    expect(await res.json()).toEqual({ ok: false, error: 'too_many', retryAfterSec: 120 });
  });
});
