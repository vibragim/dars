import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const service = { get: vi.fn(), setAuto: vi.fn(), request: vi.fn() };
const guard = vi.fn();
vi.mock('@/server/services', () => ({ siteUpdates: () => service }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: unknown) => guard(request, permission),
}));
const { GET, POST } = await import('./route');
const request = (body?: unknown) =>
  new Request('http://localhost:3000/api/studio/updates', {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(() => {
  for (const fn of Object.values(service)) fn.mockReset().mockResolvedValue({ ok: true });
  guard.mockReset().mockResolvedValue({ ok: true, user: { userId: 'teacher-1' } });
});

describe('/api/studio/updates', () => {
  it('только с правом settings.manage; отказ — без действий', async () => {
    guard.mockResolvedValue({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await GET(request())).status).toBe(403);
    expect((await POST(request({ action: 'start' }))).status).toBe(403);
    for (const call of guard.mock.calls) expect(call[1]).toBe('settings.manage');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('просьба и выключатель; версию и адрес передать нельзя', async () => {
    expect((await POST(request({ action: 'start' }))).status).toBe(200);
    expect(service.request).toHaveBeenCalledWith('teacher-1');
    await POST(request({ action: 'auto', auto: false }));
    expect(service.setAuto).toHaveBeenCalledWith('teacher-1', false);
    for (const bad of [{}, { action: 'start', version: 'x' }, { action: 'auto' }]) {
      expect((await POST(request(bad))).status).toBe(400);
    }
    service.request.mockResolvedValue({ ok: false, error: 'already' });
    expect((await POST(request({ action: 'start' }))).status).toBe(409);
  });
});
