import { requireUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json } from '@/server/http';
import { mfa } from '@/server/services';

/** Начать настройку TOTP: возвращает otpauth:// для QR-кода. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const result = await mfa().beginSetup(auth.user);
  return 'error' in result ? error(409, result.error) : json({ ok: true, ...result });
}
