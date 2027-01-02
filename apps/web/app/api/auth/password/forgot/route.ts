import { rejectCrossSite } from '@/server/auth/route-helpers';
import { EmailOnlyInput } from '@/server/auth/validation';
import { clientIp, error, json, readBody } from '@/server/http';
import { emailAuth } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, EmailOnlyInput);
  if (!body.ok) return body.response;
  const result = await emailAuth().requestPasswordReset(
    body.data.email,
    { ip: clientIp(request) },
    body.data.next,
  );
  return result.ok ? json({ ok: true }) : error(429, result.error);
}
