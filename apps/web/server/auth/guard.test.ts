import { describe, expect, it, vi } from 'vitest';

let user: { userId: string; role: string; mfaSatisfied: boolean } | null = null;
vi.mock('server-only', () => ({}));
vi.mock('./cookies', () => ({ currentUser: async () => user }));

const { requireAnyPermission, requireConfirmedUser } = await import('./guard');

describe('requireAnyPermission', () => {
  it('достаточно одного права из списка', async () => {
    user = { userId: 'u', role: 'assistant', mfaSatisfied: true };
    expect((await requireAnyPermission(['quiz.publish', 'quiz.create'])).ok).toBe(true);
  });

  it('ни одного — 403; гость — 401; команда без кода — как слушатель', async () => {
    user = { userId: 'u', role: 'moderator', mfaSatisfied: true };
    const denied = await requireAnyPermission(['poll.create', 'quiz.create']);
    expect(denied.ok ? 0 : denied.response.status).toBe(403);
    user = null;
    const guest = await requireAnyPermission(['poll.create']);
    expect(guest.ok ? 0 : guest.response.status).toBe(401);
    user = { userId: 'u', role: 'teacher', mfaSatisfied: false };
    const noMfa = await requireAnyPermission(['poll.create', 'quiz.create']);
    expect(noMfa.ok ? 0 : noMfa.response.status).toBe(403);
  });
});

describe('requireConfirmedUser', () => {
  const status = async () => {
    const r = await requireConfirmedUser();
    return r.ok ? 200 : r.response.status;
  };
  it('команда без кода приложения не управляет входом: один пароль не даёт сменить его', async () => {
    user = { userId: 'u', role: 'teacher', mfaSatisfied: false };
    expect(await status()).toBe(403);
    user = { userId: 'u', role: 'teacher', mfaSatisfied: true };
    expect(await status()).toBe(200);
    user = { userId: 'u', role: 'listener', mfaSatisfied: true };
    expect(await status()).toBe(200);
    user = null;
    expect(await status()).toBe(401);
  });
});
