import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const setIntake = vi.fn();
const guard = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ setIntake }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { PUT } = await import('./route');
const call = (body: unknown) =>
  PUT(
    new Request('http://localhost:3000/api/studio/question-intake', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  setIntake.mockReset();
  setIntake.mockResolvedValue({ ok: true });
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'moderator-1', role: 'moderator', mfaSatisfied: true },
  });
});

describe('PUT /api/studio/question-intake', () => {
  it('открыть или закрыть приём — право question.moderate', async () => {
    expect((await call({ open: false, until: '2027-01-10' })).status).toBe(200);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'question.moderate');
    expect(setIntake).toHaveBeenCalledWith(
      { userId: 'moderator-1', role: 'moderator' },
      { open: false, until: '2027-01-10' },
    );
  });

  it('неверная дата — 400', async () => {
    expect((await call({ open: false, until: '10.01.2027' })).status).toBe(400);
    expect((await call({ open: 'да', until: null })).status).toBe(400);
    expect(setIntake).not.toHaveBeenCalled();
    setIntake.mockResolvedValueOnce({ ok: false, error: 'bad_date' });
    expect((await call({ open: false, until: '2020-01-01' })).status).toBe(400);
  });
});
