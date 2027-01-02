import { z } from 'zod';
import { json } from '@/server/http';
import { failure, studioGuard, uploadsOrUnavailable } from '@/server/studio-route';

/** Все части дошли: собрать файл и поставить в очередь на обработку. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const svc = uploadsOrUnavailable();
  if (!svc.ok) return svc.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await svc.uploads.complete(auth.user.userId, id.data);
  return r.ok ? json(r) : failure(r.error);
}
