import { beforeEach, describe, expect, it, vi } from 'vitest';

const withdraw = vi.fn();
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ withdraw }) }));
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

const { DELETE } = await import('./route');
const ID = '4b3f1c9e-2a7d-4e8b-b1c6-9d0e5f7a3b21';
const USER = {
  userId: '0193d6f0-1111-7000-8000-00000000000a',
  role: 'listener',
  mfaSatisfied: true,
};
const call = (id: string, origin = 'http://localhost:3000') =>
  DELETE(
    new Request(`http://localhost:3000/api/questions/${id}`, {
      method: 'DELETE',
      headers: { origin },
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  withdraw.mockReset();
  withdraw.mockResolvedValue({ ok: true });
  requirePermission.mockReset();
  requirePermission.mockResolvedValue({ ok: true, user: USER });
});

describe('DELETE /api/questions/[id]', () => {
  it('автор убирает свой вопрос; право question.ask; чужой сайт — отказ', async () => {
    expect((await call(ID)).status).toBe(200);
    expect(requirePermission).toHaveBeenCalledWith('question.ask');
    expect(withdraw).toHaveBeenCalledWith({ userId: USER.userId, role: 'listener' }, ID);
    expect((await call(ID, 'https://evil.example')).status).toBe(403);
    expect(withdraw).toHaveBeenCalledTimes(1);
  });

  it('чужой, отвеченный и несуществующий — одинаково 404', async () => {
    withdraw.mockResolvedValueOnce({ ok: false, error: 'not_found' });
    expect((await call(ID)).status).toBe(404);
    expect((await call('abc')).status).toBe(404);
    expect(withdraw).toHaveBeenCalledTimes(1);
  });
});
