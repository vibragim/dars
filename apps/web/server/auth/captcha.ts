import { leadingZeroBits } from '@/lib/captcha-work';
import { createHash } from 'node:crypto';
import { deriveKey, hmac, randomToken, safeEqual } from '../crypto';
import type { Env } from '../env';
import type { CaptchaVerifier } from './email-auth';

/**
 * Yandex SmartCaptcha: проверка токена на сервере.
 * https://yandex.cloud/ru/docs/smartcaptcha/concepts/validation
 * Без ключа (только в разработке) капча считается пройденной; в проде ключ
 * обязателен — это проверяет server/env.ts.
 */
export function createSmartCaptchaVerifier(serverKey: string | undefined): CaptchaVerifier {
  if (!serverKey) return async () => true;
  return async (token, ip) => {
    if (!token) return false;
    const body = new URLSearchParams({ secret: serverKey, token, ip });
    try {
      const res = await fetch('https://smartcaptcha.yandexcloud.net/validate', {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { status?: string };
      return data.status === 'ok';
    } catch {
      return false; // при сбое сервиса капчи — отказ, а не пропуск
    }
  };
}

/** Какая капча на этом сайте. Если настроено несколько, работает самая строгая. */
export function captchaKind(
  e: Pick<Env, 'CAPTCHA_BUILTIN' | 'CAPTCHA_DISABLED'> &
    Partial<Pick<Env, 'SMARTCAPTCHA_SERVER_KEY' | 'SMARTCAPTCHA_CLIENT_KEY'>>,
): 'yandex' | 'builtin' | 'none' {
  if (e.SMARTCAPTCHA_SERVER_KEY) return 'yandex';
  return e.CAPTCHA_BUILTIN ? 'builtin' : 'none';
}

/** builtin — встроенная проверка (ADR 0027), yandex — SmartCaptcha с ключами. */
export type FormCaptcha = { kind: 'builtin' } | { kind: 'yandex'; siteKey: string };

/** Какую проверку показать в форме входа и регистрации; null — её нет (показ, разработка). */
export function formCaptcha(e: Parameters<typeof captchaKind>[0]): FormCaptcha | null {
  if (captchaKind(e) === 'builtin') return { kind: 'builtin' };
  return e.SMARTCAPTCHA_CLIENT_KEY ? { kind: 'yandex', siteKey: e.SMARTCAPTCHA_CLIENT_KEY } : null;
}

const CHALLENGE_TTL_MS = 10 * 60_000;
/** Около 65 тысяч хэшей: в браузере примерно секунда, на старом телефоне несколько. */
const CHALLENGE_BITS = 16;

export type BuiltinCaptcha = {
  issue: () => { challenge: string; bits: number };
  verify: CaptchaVerifier;
};

/**
 * Встроенная капча (ADR 0027): не нужны ни ключи, ни чужой сервис. Задание подписано,
 * поэтому выданные задания нигде не хранятся; запоминаются только использованные,
 * до конца их срока. Сайт работает одним процессом, памяти процесса достаточно.
 */
export function createBuiltinCaptcha(
  secret: string,
  { bits = CHALLENGE_BITS, now = Date.now }: { bits?: number; now?: () => number } = {},
): BuiltinCaptcha {
  const key = deriveKey(secret, 'captcha').toString('base64url');
  const used = new Map<string, number>();
  return {
    issue() {
      const body = `${randomToken(16)}.${(now() + CHALLENGE_TTL_MS).toString(36)}`;
      return { challenge: `${body}.${hmac(key, body)}`, bits };
    },
    async verify(token) {
      const match = /^([\w-]{22})\.([0-9a-z]{1,11})\.([\w-]{43})\.(\d{1,12})$/.exec(token ?? '');
      if (!token || !match) return false;
      const [, nonce, expires, sign] = match as unknown as [string, string, string, string];
      if (!safeEqual(sign, hmac(key, `${nonce}.${expires}`))) return false;
      const expiresAt = parseInt(expires, 36);
      if (expiresAt < now()) return false;
      if (leadingZeroBits(createHash('sha256').update(token).digest()) < bits) return false;
      if (used.has(nonce)) return false;
      for (const [old, until] of used) if (until < now()) used.delete(old);
      used.set(nonce, expiresAt);
      return true;
    },
  };
}
