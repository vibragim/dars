import { clearDeviceCookie } from '@/server/auth/cookies';
import { requireConfirmedUser } from '@/server/auth/guard';
import { clientInfo, rejectCrossSite, rememberDevice } from '@/server/auth/route-helpers';
import { ChangePasswordInput } from '@/server/auth/validation';
import { error, json, readBody } from '@/server/http';
import { emailAuth } from '@/server/services';

/** Сменить свой пароль. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireConfirmedUser();
  if (!auth.ok) return auth.response;
  const body = await readBody(request, ChangePasswordInput);
  if (!body.ok) return body.response;
  const result = await emailAuth().changePassword(auth.user, body.data, clientInfo(request));
  if (!result.ok) {
    return error(
      result.error === 'locked' ? 429 : 400,
      result.error === 'wrong_password' ? 'wrong_current_password' : result.error,
      result.error === 'locked' ? { retryAfterSec: result.retryAfterSec } : {},
    );
  }
  await clearDeviceCookie();
  await rememberDevice(request, auth.user.userId, { notify: false });
  return json({ ok: true });
}
