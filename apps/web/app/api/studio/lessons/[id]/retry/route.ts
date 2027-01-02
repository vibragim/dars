import { z } from 'zod';
import { json } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** Обработать аудиофайл урока ещё раз, без новой загрузки. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await studio().retryAudio(auth.user.userId, id.data);
  return r.ok ? json({ ok: true }) : failure(r.error);
}
