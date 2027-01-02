import { z } from 'zod';
import { requireUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { mfa } from '@/server/services';

/** Новые коды восстановления взамен прежних: по свежему коду из приложения. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readBody(request, z.object({ code: z.string().regex(/^\d{6}$/) }));
  if (!body.ok) return body.response;
  const result = await mfa().renewRecoveryCodes(auth.user, body.data.code);
  if ('error' in result) return error(result.error === 'locked' ? 429 : 400, result.error);
  return json({ ok: true, ...result });
}
