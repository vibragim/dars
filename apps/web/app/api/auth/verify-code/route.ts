import {
  clearSignupCookie,
  readSessionToken,
  readSignup,
  setSessionCookie,
} from '@/server/auth/cookies';
import { clientInfo, rejectCrossSite, rememberDevice } from '@/server/auth/route-helpers';
import { deleteSession } from '@/server/auth/session';
import { CodeInput } from '@/server/auth/validation';
import { error, json, readBody } from '@/server/http';
import { db, emailAuth } from '@/server/services';

/** Подтвердить почту кодом из письма и войти: только в браузере, где регистрировались. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, CodeInput);
  if (!body.ok) return body.response;
  const signup = await readSignup();
  if (!signup) return error(400, 'signup_expired');
  const { device } = clientInfo(request);
  const result = await emailAuth().verifyCode({ ...signup, code: body.data.code }, device);
  if (!result.ok) return error(400, result.error);
  const previous = await readSessionToken();
  if (previous) await deleteSession(db(), previous);
  await setSessionCookie(result.token);
  await clearSignupCookie();
  await rememberDevice(request, result.userId, { notify: false });
  return json({ ok: true });
}
