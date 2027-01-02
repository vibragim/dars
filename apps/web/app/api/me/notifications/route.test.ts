import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = {
  update: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  resubscribe: vi.fn(),
  unsubscribeOthers: vi.fn(),
  device: vi.fn(),
  follow: vi.fn(),
  unfollow: vi.fn(),
  followState: vi.fn(),
};
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ notifications: () => service }));
vi.mock('@/server/auth/guard', () => ({
  requirePermission: (permission: unknown) => requirePermission(permission),
}));
vi.mock('@/server/auth/route-helpers', () => ({
  rejectCrossSite: (request: Request) =>
    request.headers.get('origin') === 'https://evil.example'
      ? Response.json({ error: 'cross_site' }, { status: 403 })
      : null,
}));

const settings = await import('./route');
const push = await import('../push/route');
const follows = await import('../follows/[id]/route');
const ID = '0193d6f0-1111-7000-8000-00000000000c';
const LISTENER = { userId: 'listener-1', role: 'listener', mfaSatisfied: true };
const SUB = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
};
const request = (method: string, body?: unknown, origin?: string) =>
  new Request('http://localhost:3000/api/me/x', {
    method,
    headers: {
      'content-type': 'application/json',
      ...(origin ? { origin } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const fn of Object.values(service)) {
    fn.mockReset();
    fn.mockResolvedValue({ ok: true, settings: {} });
  }
  requirePermission.mockReset();
  requirePermission.mockResolvedValue({ ok: true, user: LISTENER });
});

describe('свои уведомления', () => {
  it('право — notify.subscribe; гостю — 401, чужому сайту — отказ, сервис не вызывается', async () => {
    requirePermission.mockResolvedValue({ ok: true, user: null });
    expect((await settings.PATCH(request('PATCH', { news: false }))).status).toBe(401);
    expect((await push.POST(request('POST', { action: 'subscribe', ...SUB }))).status).toBe(401);
    expect((await follows.PUT(request('PUT'), ctx())).status).toBe(401);
    requirePermission.mockResolvedValue({ ok: true, user: LISTENER });
    const cross = request('PATCH', { news: false }, 'https://evil.example');
    expect((await settings.PATCH(cross)).status).toBe(403);
    for (const call of requirePermission.mock.calls) expect(call[0]).toBe('notify.subscribe');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('настройки: только известные поля, хотя бы одно', async () => {
    expect((await settings.PATCH(request('PATCH', {}))).status).toBe(400);
    expect((await settings.PATCH(request('PATCH', { admin: true }))).status).toBe(400);
    expect((await settings.PATCH(request('PATCH', { news: 'yes' }))).status).toBe(400);
    const res = await settings.PATCH(request('PATCH', { email: true, news: false }));
    expect(res.status).toBe(200);
    expect(service.update).toHaveBeenCalledWith(
      { userId: 'listener-1', role: 'listener' },
      { email: true, news: false },
    );
  });

  it('отказы сервиса: нет почты — 409, часто — 429 с Retry-After', async () => {
    service.update.mockResolvedValueOnce({ ok: false, error: 'no_email' });
    expect((await settings.PATCH(request('PATCH', { email: true }))).status).toBe(409);
    service.update.mockResolvedValueOnce({ ok: false, error: 'too_many', retryAfterSec: 17 });
    const res = await settings.PATCH(request('PATCH', { news: true }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('17');
  });

  it('push: включить, выключить, проверить этот браузер', async () => {
    const actor = { userId: 'listener-1', role: 'listener' };
    await push.POST(request('POST', { action: 'subscribe', ...SUB }));
    expect(service.subscribe).toHaveBeenCalledWith(actor, {
      endpoint: SUB.endpoint,
      ...SUB.keys,
    });
    service.subscribe.mockResolvedValueOnce({ ok: false, error: 'bad_endpoint' });
    expect((await push.POST(request('POST', { action: 'subscribe', ...SUB }))).status).toBe(400);
    await push.POST(request('POST', { action: 'unsubscribe', endpoint: SUB.endpoint }));
    expect(service.unsubscribe).toHaveBeenCalledWith(actor, SUB.endpoint);
    service.device.mockResolvedValueOnce(true);
    const res = await push.POST(request('POST', { action: 'check', endpoint: SUB.endpoint }));
    expect(await res.json()).toEqual({ ok: true, subscribed: true });
    const long = { action: 'check', endpoint: `https://fcm.googleapis.com/${'a'.repeat(2000)}` };
    expect((await push.POST(request('POST', long))).status).toBe(400);
  });

  it('push: браузер сменил подписку; выключить на других устройствах', async () => {
    const actor = { userId: 'listener-1', role: 'listener' };
    const old = 'https://fcm.googleapis.com/fcm/send/old';
    // без старого адреса перенос не принимается
    expect((await push.POST(request('POST', { action: 'resubscribe', ...SUB }))).status).toBe(400);
    await push.POST(request('POST', { action: 'resubscribe', oldEndpoint: old, ...SUB }));
    expect(service.resubscribe).toHaveBeenCalledWith(actor, {
      oldEndpoint: old,
      endpoint: SUB.endpoint,
      ...SUB.keys,
    });
    service.resubscribe.mockResolvedValueOnce({ ok: false, error: 'not_found' });
    expect(
      (await push.POST(request('POST', { action: 'resubscribe', oldEndpoint: old, ...SUB })))
        .status,
    ).toBe(404);
    service.unsubscribeOthers.mockResolvedValueOnce({ ok: true, removed: 2 });
    const res = await push.POST(
      request('POST', { action: 'unsubscribe_others', endpoint: SUB.endpoint }),
    );
    expect(await res.json()).toEqual({ ok: true, removed: 2 });
    expect(service.unsubscribeOthers).toHaveBeenCalledWith(actor, SUB.endpoint);
    // в этом браузере push нет — выключается везде
    await push.POST(request('POST', { action: 'unsubscribe_others' }));
    expect(service.unsubscribeOthers).toHaveBeenLastCalledWith(actor, null);
  });

  it('«Следить за плейлистом»: включить и выключить; кривой id — 404', async () => {
    service.followState.mockResolvedValueOnce({ following: true, reaches: false, off: 'lessons' });
    const res = await follows.PUT(request('PUT'), ctx());
    // дойдёт ли весть о новом уроке — чтобы кнопка подсказала, что включить
    expect(await res.json()).toEqual({
      ok: true,
      following: true,
      reaches: false,
      off: 'lessons',
    });
    expect(service.follow).toHaveBeenCalledWith({ userId: 'listener-1', role: 'listener' }, ID);
    expect(await (await follows.DELETE(request('DELETE'), ctx())).json()).toEqual({
      ok: true,
      following: false,
    });
    expect((await follows.PUT(request('PUT'), ctx('не-uuid'))).status).toBe(404);
    service.follow.mockResolvedValueOnce({ ok: false, error: 'not_found' });
    expect((await follows.PUT(request('PUT'), ctx())).status).toBe(404);
    service.follow.mockResolvedValueOnce({ ok: false, error: 'limit' });
    expect((await follows.PUT(request('PUT'), ctx())).status).toBe(409);
  });
});
