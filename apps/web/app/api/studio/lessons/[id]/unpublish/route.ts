import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** to: «Скрыт» (по умолчанию) или обратно в черновики. */
const Input = z.object({ to: z.enum(['archived', 'draft']).optional() });

/** Убрать урок от слушателей (только преподаватель). */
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
  const r = await studio().unpublish(auth.user.userId, id.data, body.data.to);
  return r.ok ? json(r) : failure(r.error);
}
