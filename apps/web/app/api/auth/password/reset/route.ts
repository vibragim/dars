import { rejectCrossSite } from '@/server/auth/route-helpers';
import { ResetInput } from '@/server/auth/validation';
import { clientIp, error, json, readBody } from '@/server/http';
import { emailAuth } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, ResetInput);
  if (!body.ok) return body.response;
  const result = await emailAuth().resetPassword(body.data.token, body.data.password, {
    ip: clientIp(request),
  });
  return result.ok ? json({ ok: true }) : error(400, result.error);
}
