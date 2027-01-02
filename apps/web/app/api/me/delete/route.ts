import { z } from 'zod';
import { clearSessionCookie, currentUser } from '@/server/auth/cookies';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { clientIp, error, json, readBody } from '@/server/http';
import { accountDeletion } from '@/server/services';

const Input = z.strictObject({
  confirm: z.literal(true),
  password: z.string().max(256).optional(),
});
const STATUS: Record<string, number> = { locked: 429, staff_account: 403, not_found: 404 };

/** Удалить свой аккаунт. Вернуть его нельзя. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const user = await currentUser();
  if (!user) return error(401, 'unauthorized');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const result = await accountDeletion().remove(user.userId, body.data.password, {
    ip: clientIp(request),
  });
  if (!result.ok) {
    return error(
      STATUS[result.error] ?? 400,
      result.error === 'wrong_password' ? 'wrong_current_password' : result.error,
      result.error === 'locked' ? { retryAfterSec: result.retryAfterSec } : {},
    );
  }
  await clearSessionCookie();
  return json({ ok: true });
}
