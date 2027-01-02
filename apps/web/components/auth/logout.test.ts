import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logout, PUSH_FORGET_MS } from './logout';

/**
 * Выход из аккаунта выключает push этого браузера (ADR 0020): уведомления
 * вышедшего не должны приходить следующему, кто сядет за компьютер. Сбой или
 * долгий ответ push выходу не мешает.
 */
type Call = { url: string; body: unknown };

function browser(opts: { subscription?: boolean; hang?: boolean; broken?: boolean } = {}) {
  const calls: Call[] = [];
  const unsubscribed: string[] = [];
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/here',
    unsubscribe: vi.fn(async () => {
      unsubscribed.push('here');
      return true;
    }),
  };
  vi.stubGlobal('window', { PushManager: class {}, Notification: class {} });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: async () => {
        if (opts.broken) throw new Error('worker');
        if (opts.hang) return new Promise(() => undefined);
        return {
          pushManager: { getSubscription: async () => (opts.subscription === false ? null : sub) },
        };
      },
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
    }),
  );
  return { calls, unsubscribed };
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

describe('выход из аккаунта', () => {
  it('сначала push выключается на сайте и в браузере, потом выход', async () => {
    const b = browser();
    expect((await logout()).ok).toBe(true);
    expect(b.calls).toEqual([
      {
        url: '/api/me/push',
        body: { action: 'unsubscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/here' },
      },
      { url: '/api/auth/logout', body: {} },
    ]);
    expect(b.unsubscribed).toEqual(['here']);
  });

  it('push в этом браузере нет или он не умеет push — просто выход', async () => {
    const b = browser({ subscription: false });
    await logout();
    vi.stubGlobal('window', {});
    await logout();
    expect(b.calls).toEqual([
      { url: '/api/auth/logout', body: {} },
      { url: '/api/auth/logout', body: {} },
    ]);
  });

  it('сбой или долгий ответ push выходу не мешает', async () => {
    const broken = browser({ broken: true });
    await logout();
    expect(broken.calls).toEqual([{ url: '/api/auth/logout', body: {} }]);
    vi.unstubAllGlobals();
    vi.useFakeTimers();
    const hang = browser({ hang: true });
    const done = logout();
    await vi.advanceTimersByTimeAsync(PUSH_FORGET_MS);
    expect((await done).ok).toBe(true);
    expect(hang.calls).toEqual([{ url: '/api/auth/logout', body: {} }]);
  });
});
