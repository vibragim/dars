import {
  readDeviceToken,
  readSessionToken,
  setSessionCookie,
  setSignupCookie,
} from '@/server/auth/cookies';
import { clientInfo, rejectCrossSite, rememberDevice } from '@/server/auth/route-helpers';
import { deleteSession } from '@/server/auth/session';
import { LoginInput } from '@/server/auth/validation';
import { error, json, readBody } from '@/server/http';
import { randomToken } from '@/server/crypto';
import { db, emailAuth, trustedDevices } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, LoginInput);
  if (!body.ok) return body.response;

  const client = clientInfo(request);
  const result = await emailAuth().login(body.data, client);
  if (!result.ok) {
    if (result.error === 'locked') {
      return error(429, 'locked', { retryAfterSec: result.retryAfterSec });
    }
    if (result.error === 'email_not_verified') {
      // пароль верный: сразу шлём новый код, форма входа покажет, куда его ввести
      const signup = { ticket: randomToken(), email: body.data.email, next: body.data.next };
      const sent = await emailAuth().resumeSignup({ ...signup, ...body.data }, client);
      if (!sent.ok) return error(sent.error === 'rate_limited' ? 429 : 403, sent.error);
      await setSignupCookie(signup);
      return error(403, 'email_not_verified', { codeSent: true });
    }
    const status = { captcha_required: 428, invalid_credentials: 401 };
    return error(status[result.error], result.error);
  }
  // Ротация: старая сессия (если была) удаляется, выдаётся новая.
  const previous = await readSessionToken();
  if (previous) await deleteSession(db(), previous);
  // знакомое устройство: код приложения не спрашиваем
  await trustedDevices().confirm(
    { userId: result.userId, sessionToken: result.token },
    await readDeviceToken(),
  );
  await setSessionCookie(result.token);
  await rememberDevice(request, result.userId, { notify: true });
  return json({ ok: true });
}
