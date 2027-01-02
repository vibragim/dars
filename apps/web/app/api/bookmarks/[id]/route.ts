import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json } from '@/server/http';
import { progress } from '@/server/services';

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('bookmark.manage');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) return error(404, 'not_found');
  return (await progress().removeBookmark(auth.user.userId, id.data))
    ? json({ ok: true })
    : error(404, 'not_found');
}
