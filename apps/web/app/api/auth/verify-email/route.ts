import { clearSignupCookie, readSessionToken, setSessionCookie } from '@/server/auth/cookies';
import { clientInfo, rejectCrossSite, rememberDevice } from '@/server/auth/route-helpers';
import { deleteSession } from '@/server/auth/session';
import { VerifyInput } from '@/server/auth/validation';
import { error, json, readBody } from '@/server/http';
import { db, emailAuth } from '@/server/services';

/** Подтвердить почту и войти: пароль человек только что ввёл. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, VerifyInput);
  if (!body.ok) return body.response;
  const result = await emailAuth().verifyEmail(
    body.data.token,
    body.data.password,
    clientInfo(request).device,
  );
  if (!result.ok) return error(result.error === 'wrong_password' ? 401 : 400, result.error);
  const previous = await readSessionToken();
  if (previous) await deleteSession(db(), previous);
  await setSessionCookie(result.token);
  await clearSignupCookie();
  await rememberDevice(request, result.userId, { notify: false });
  return json({ ok: true });
}
