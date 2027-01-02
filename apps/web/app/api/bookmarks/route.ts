import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { createLimiter } from '@/server/rate-limit';
import { progress } from '@/server/services';

const Input = z.object({
  slug: z.string().min(1).max(200),
  positionSec: z.number().finite().min(0),
  note: z.string().max(280).optional(),
});

/** Моменты сохраняют рукой: чаще раза в две секунды — это уже программа. */
const limiter = createLimiter(30, 60_000);

/** «Сохранить момент». */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('bookmark.manage');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  if (limiter.take(auth.user.userId) !== true) return error(429, 'too_many');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const result = await progress().addBookmark(auth.user.userId, body.data);
  if ('error' in result) return error(result.error === 'limit' ? 409 : 404, result.error);
  return json({ ok: true, id: result.id });
}
