import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** seen — версия урока, которую видел преподаватель (ADR 0025). */
const Input = z.object({ seen: z.string().max(64) });

/** Опубликовать урок. Только преподаватель (content.publish). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.publish');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await studio().publish(auth.user.userId, id.data, body.data.seen);
  return r.ok ? json(r) : failure(r.error);
}
