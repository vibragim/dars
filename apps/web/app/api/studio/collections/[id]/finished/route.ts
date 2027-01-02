import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ finished: z.boolean() });

/**
 * Цикл завершён или снова идёт (команда, content.edit). Завершённый цикл не
 * попадает в «Что нового» на Главной.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await studio().setFinished(auth.user.userId, id.data, body.data.finished);
  return r.ok ? json(r) : failure(r.error);
}
