import { clearSignupCookie, setSignupCookie } from '@/server/auth/cookies';
import { clientInfo, rejectCrossSite } from '@/server/auth/route-helpers';
import { RegisterInput } from '@/server/auth/validation';
import { randomToken } from '@/server/crypto';
import { error, json, readBody } from '@/server/http';
import { getLocale } from '@/server/prefs';
import { emailAuth } from '@/server/services';

const STATUS: Record<string, number> = {
  captcha_required: 428,
  rate_limited: 429,
  registration_closed: 403,
};

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, RegisterInput);
  if (!body.ok) return body.response;
  const locale = body.data.locale ?? (await getLocale());
  // билет получают все, и тот, чей адрес занят: по ответу этого не понять
  const ticket = randomToken();
  const result = await emailAuth().register({ ...body.data, locale, ticket }, clientInfo(request));
  if (!result.ok) return error(STATUS[result.error] ?? 400, result.error);
  await setSignupCookie({ ticket, email: body.data.email, next: body.data.next });
  return json({ ok: true });
}

/** «Изменить почту»: начать регистрацию заново. */
export async function DELETE(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  await clearSignupCookie();
  return json({ ok: true });
}
