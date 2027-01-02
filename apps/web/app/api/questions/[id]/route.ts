import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json } from '@/server/http';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';

/**
 * Автор убирает свой вопрос, пока на него не ответили. Чужой, отвеченный и
 * несуществующий вопрос — одинаковый 404: по ответу не узнать, чей вопрос.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('question.ask');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return error(404, 'not_found');
  const r = await questions().withdraw(questionActor(auth.user), id.data);
  return r.ok ? json({ ok: true }) : error(404, 'not_found');
}
