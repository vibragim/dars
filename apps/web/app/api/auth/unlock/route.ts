import { TokenInput } from '@/server/auth/validation';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { emailAuth } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, TokenInput);
  if (!body.ok) return body.response;
  return (await emailAuth().unlock(body.data.token))
    ? json({ ok: true })
    : error(400, 'invalid_token');
}
