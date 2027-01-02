import { acceptCover } from '@/server/cover-pack';
import { readLimited } from '@/server/fetch-limited';
import { error, json } from '@/server/http';
import { db, storage } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';
import { MAX_COVER_BYTES } from '@/server/thumbnails';

/** Обложка ролика YouTube, которую скачал браузер команды. */
export async function PUT(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const s = storage();
  if (!s) return error(503, 'storage_not_configured');
  const bytes = await readLimited(request, MAX_COVER_BYTES.youtube);
  if (!bytes) return failure('too_large');
  const { id } = await ctx.params;
  const r = await acceptCover(db(), s, id, bytes);
  return r.ok ? json(r) : failure(r.error);
}
