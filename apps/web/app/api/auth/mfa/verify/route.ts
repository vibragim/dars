import { z } from 'zod';
import { deviceLabel } from '@/lib/device-label';
import { setDeviceCookie } from '@/server/auth/cookies';
import { requireUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { mfa, trustedDevices } from '@/server/services';

const Input = z.union([
  z.object({ code: z.string().regex(/^\d{6}$/), remember: z.boolean().optional() }),
  z.object({ recoveryCode: z.string().min(8).max(32) }),
]);

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const result = await mfa().verify(auth.user, body.data);
  if (result.ok) {
    // код восстановления устройство не запоминает: им входят, когда телефона нет
    if ('code' in body.data && body.data.remember) {
      const label = deviceLabel(request.headers.get('user-agent'));
      const device = await trustedDevices().remember(auth.user.userId, label);
      await setDeviceCookie(device.token, device.expiresAt);
    }
    return json({ ok: true });
  }
  return error(result.error === 'locked' ? 429 : 400, result.error);
}
