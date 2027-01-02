import { beforeEach, describe, expect, it, vi } from 'vitest';

const vote = vi.fn();
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ polls: () => ({ vote }) }));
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
const OPTION = '0193d6f0-2222-7000-8000-00000000000b';
const USER = {
  userId: '0193d6f0-3333-7000-8000-00000000000c',
  role: 'listener',
  mfaSatisfied: true,
};
const call = (body: unknown, opts: { id?: string; origin?: string } = {}) =>
  POST(
    new Request(`http://localhost:3000/api/polls/${opts.id ?? ID}`, {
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
  vote.mockReset();
  vote.mockResolvedValue({ ok: true, poll: { id: ID, voters: 1 } });
  requirePermission.mockReset();
  requirePermission.mockResolvedValue({ ok: true, user: USER });
});

describe('POST /api/polls/[id]', () => {
  it('право poll.vote; гость и чужой сайт — без голоса', async () => {
    requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ ok: false }, { status: 401 }),
    });
    expect((await call({ optionIds: [OPTION] })).status).toBe(401);
    expect(requirePermission).toHaveBeenCalledWith('poll.vote');
    expect((await call({ optionIds: [OPTION] }, { origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect(vote).not.toHaveBeenCalled();
  });

  it('голос — от имени вошедшего; член команды без кода — как слушатель', async () => {
    const res = await call({ optionIds: [OPTION] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, poll: { id: ID, voters: 1 } });
    expect(vote).toHaveBeenCalledWith({ userId: USER.userId, role: 'listener' }, ID, [OPTION]);
    requirePermission.mockResolvedValueOnce({
      ok: true,
      user: { ...USER, role: 'editor', mfaSatisfied: false },
    });
    await call({ optionIds: [OPTION] });
    expect(vote.mock.calls[1]?.[0]).toEqual({ userId: USER.userId, role: 'listener' });
  });

  it('неверное тело или адрес — без вызова сервиса', async () => {
    expect((await call({ optionIds: [] })).status).toBe(400);
    expect((await call({ optionIds: ['nope'] })).status).toBe(400);
    expect((await call({ optionIds: Array.from({ length: 11 }, () => OPTION) })).status).toBe(400);
    expect((await call({ optionIds: [OPTION] }, { id: 'nope' })).status).toBe(404);
    expect(vote).not.toHaveBeenCalled();
  });

  it('причины отказа — свои коды; при частых голосах — Retry-After', async () => {
    for (const [code, status] of [
      ['forbidden', 403],
      ['module_off', 404],
      ['not_found', 404],
      ['closed', 409],
      ['bad_choice', 400],
    ] as const) {
      vote.mockResolvedValueOnce({ ok: false, error: code });
      const res = await call({ optionIds: [OPTION] });
      expect([code, res.status]).toEqual([code, status]);
    }
    vote.mockResolvedValueOnce({ ok: false, error: 'too_many', retryAfterSec: 42 });
    const res = await call({ optionIds: [OPTION] });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
  });
});
