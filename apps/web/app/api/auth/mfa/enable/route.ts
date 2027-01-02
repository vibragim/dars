import { z } from 'zod';
import { requireUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { mfa } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readBody(request, z.object({ code: z.string().regex(/^\d{6}$/) }));
  if (!body.ok) return body.response;
  const result = await mfa().enable(auth.user, body.data.code);
  return 'error' in result ? error(400, result.error) : json({ ok: true, ...result });
}
