'use client';

import { forgetAccount } from '@/lib/progress-store';
import { dropAllKeys } from '@/lib/request-key';
import { currentSubscription, pushSupported } from '../notify/push-control';
import { postJson, type ApiResult } from './api';

/** Сколько ждать выключения push перед выходом: выход не должен «висеть». */
export const PUSH_FORGET_MS = 3000;

/**
 * Push этого браузера выключается и на сайте, и в самом браузере: иначе
 * уведомления вышедшего приходили бы тому, кто сядет за этот компьютер
 * следующим. Ждём не дольше PUSH_FORGET_MS; любой сбой выходу не мешает (если
 * сайт не успел забыть адрес, его забудет обработчик, когда служба push ответит,
 * что подписки больше нет).
 */
export async function forgetPushHere(): Promise<void> {
  if (!pushSupported()) return;
  const work = (async () => {
    const sub = await currentSubscription();
    if (!sub) return;
    await postJson('/api/me/push', { action: 'unsubscribe', endpoint: sub.endpoint });
    await sub.unsubscribe();
  })().catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, PUSH_FORGET_MS);
  });
  await Promise.race([work, late]);
  clearTimeout(timer);
}

/** Личное в этом браузере: ключи форм и история уроков аккаунта. */
export function forgetHere(): void {
  dropAllKeys();
  forgetAccount();
}

/** Выйти из аккаунта в этом браузере. */
export async function logout(): Promise<ApiResult> {
  await forgetPushHere();
  const r = await postJson('/api/auth/logout', {});
  // черновики остаются (выходят и затем, чтобы войти иначе), а ключи форм — личные
  if (r.ok) forgetHere();
  return r;
}
