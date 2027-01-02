import { captchaKind } from '@/server/auth/captcha';
import { env } from '@/server/env';
import { error, json } from '@/server/http';
import { builtinCaptcha } from '@/server/services';

export const dynamic = 'force-dynamic';

/** Задание встроенной капчи (ADR 0027). Ничего не хранит, поэтому без ограничений. */
export function GET(): Response {
  if (captchaKind(env()) !== 'builtin') return error(404, 'not_found');
  return json({ ok: true, ...builtinCaptcha().issue() });
}
