import 'server-only';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { env } from '../env';
import { addDeviceTag } from './known-device';
import { validateSession, type SessionUser } from './session';
import { openSignup, sealSignup, SIGNUP_TTL_MS, type Signup } from './signup';
import { db } from '../services';

/**
 * В проде cookie с префиксом __Host- (только HTTPS, только этот домен, path=/).
 * На http://localhost префикс недоступен, поэтому в разработке имя без него.
 */
export function sessionCookieName(): string {
  return env().NODE_ENV === 'production' ? '__Host-it_session' : 'it_session';
}

/** Дольше браузеры cookie не хранят. */
const COOKIE_MAX_AGE_SEC = 400 * 24 * 3600;

/**
 * Срок сеанса решает база: 30 дней с последнего захода (session.ts). Продлить
 * cookie при отрисовке страницы нельзя, поэтому она заведомо живёт дольше:
 * иначе браузер выбрасывал бы из аккаунта через 30 дней после входа и того,
 * кто заходит каждый день.
 */
export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(sessionCookieName(), token, {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: COOKIE_MAX_AGE_SEC,
  });
}

/** Без Secure браузер не принимает ответ о cookie с __Host-, и она оставалась бы на устройстве. */
const gone = (name: string) => ({ name, path: '/', secure: env().NODE_ENV === 'production' });

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(gone(sessionCookieName()));
}

export async function readSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(sessionCookieName())?.value;
}

/**
 * Текущий пользователь или null (гость). При отрисовке страницы сессия
 * проверяется один раз, сколько бы компонентов ни спросили.
 */
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  // страница «нет сети» хранится на устройстве и после выхода: личного в ней быть не должно
  if ((await headers()).get('x-page-path') === '/offline') return null;
  const token = await readSessionToken();
  return token ? validateSession(db(), token, new Date()) : null;
});

const deviceCookieName = () => (env().NODE_ENV === 'production' ? '__Host-it_device' : 'it_device');

/** Знакомое устройство команды (server/auth/trusted-devices.ts). */
export async function setDeviceCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(deviceCookieName(), token, {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function readDeviceToken(): Promise<string | undefined> {
  return (await cookies()).get(deviceCookieName())?.value;
}

export async function clearDeviceCookie(): Promise<void> {
  (await cookies()).delete(gone(deviceCookieName()));
}

const signupCookieName = () => (env().NODE_ENV === 'production' ? '__Host-it_signup' : 'it_signup');

/**
 * Начатая регистрация: билет, без которого код из письма не годится. В cookie, а не
 * в памяти страницы: телефон выгружает сайт, пока человек читает почту.
 */
export async function setSignupCookie(signup: Signup): Promise<void> {
  (await cookies()).set(signupCookieName(), sealSignup(env().AUTH_SECRET, signup), {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SIGNUP_TTL_MS / 1000,
  });
}

export async function readSignup(): Promise<Signup | null> {
  const sealed = (await cookies()).get(signupCookieName())?.value;
  return openSignup(env().AUTH_SECRET, sealed, new Date());
}

export async function clearSignupCookie(): Promise<void> {
  (await cookies()).delete(gone(signupCookieName()));
}

const knownCookieName = () => (env().NODE_ENV === 'production' ? '__Host-it_known' : 'it_known');

/** Запомнить, что человек здесь уже входил; true — входил и раньше. */
export async function markKnownDevice(tag: string): Promise<boolean> {
  const store = await cookies();
  const { known, value } = addDeviceTag(store.get(knownCookieName())?.value, tag);
  store.set(knownCookieName(), value, {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: COOKIE_MAX_AGE_SEC,
  });
  return known;
}
