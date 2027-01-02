import { clearDeviceCookie } from '@/server/auth/cookies';
import { requireUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { json } from '@/server/http';
import { trustedDevices } from '@/server/services';

/** «Забыть все устройства»: код снова понадобится везде. */
export async function DELETE(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  await trustedDevices().forgetAll(auth.user.userId, auth.user.sessionId);
  await clearDeviceCookie();
  return json({ ok: true });
}
