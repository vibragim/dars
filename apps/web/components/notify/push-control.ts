'use client';

/**
 * Push в этом браузере (ADR 0020): подписка через service worker сайта и
 * PushManager. Здесь только работа с браузером; что подписка есть у человека,
 * сайт узнаёт и запоминает через /api/me/push.
 */

export type PushState = 'checking' | 'unsupported' | 'denied' | 'off' | 'on';

/** Браузер умеет push: есть service worker, PushManager и уведомления. */
export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** base64url → байты: ключ сервера (VAPID) для PushManager. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Подписка сделана с этим ключом сервера (после смены ключа её нужно сделать заново). */
export function sameServerKey(sub: PushSubscription, key: Uint8Array): boolean {
  const own = sub.options.applicationServerKey;
  if (!own) return false;
  const bytes = new Uint8Array(own);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
}

/**
 * Service worker сайта, когда он заработал. Он ставится при первом заходе;
 * если за 10 секунд не встал (выключен, сбой установки) — null.
 */
export async function siteWorker(): Promise<ServiceWorkerRegistration | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

/** Подписка этого браузера, если она уже есть (без запроса разрешения). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Адрес и ключи подписки — то, что сервер сохранит. */
export function subscriptionBody(sub: PushSubscription) {
  const keys = sub.toJSON().keys ?? {};
  return { endpoint: sub.endpoint, keys: { p256dh: keys.p256dh ?? '', auth: keys.auth ?? '' } };
}
