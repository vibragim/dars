import { z } from 'zod';
import { json } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** Открыть слушателям плейлист, который создал помощник (только преподаватель). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.publish');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await studio().showPlaylist(auth.user.userId, id.data);
  return r.ok ? json(r) : failure(r.error);
}
