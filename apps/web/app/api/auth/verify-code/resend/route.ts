import { readSignup } from '@/server/auth/cookies';
import { clientInfo, rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json } from '@/server/http';
import { emailAuth } from '@/server/services';

/** Прислать код ещё раз. Адрес берём из cookie, а не из запроса. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const signup = await readSignup();
  if (!signup) return error(400, 'signup_expired');
  const result = await emailAuth().resendCode(signup, clientInfo(request));
  return result.ok ? json({ ok: true }) : error(429, result.error);
}
