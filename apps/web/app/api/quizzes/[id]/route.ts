import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { quizActor, type SubmitResult } from '@/server/quizzes';
import { quizzes } from '@/server/services';

const Input = z.object({
  answers: z.array(z.object({ questionId: z.uuid(), optionIds: z.array(z.uuid()).max(6) })).max(50),
});

const STATUS: Record<Extract<SubmitResult, { ok: false }>['error'], number> = {
  forbidden: 403,
  verify_email: 403,
  module_off: 404,
  not_found: 404,
  incomplete: 400,
  bad_answer: 400,
  too_many: 429,
};

/**
 * Сдать тест (quiz.take и подтверждённая почта, ADR 0019). Проверяет сервер;
 * верные ответы и пояснения приходят только в итогах.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('quiz.take');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return error(404, 'not_found');
  const body = await readBody(request, Input, 20_000);
  if (!body.ok) return body.response;
  const r = await quizzes().submit(quizActor(auth.user), id.data, body.data.answers);
  if (r.ok) return json({ ok: true, result: r.result });
  if (r.error === 'too_many') {
    return json(
      { ok: false, error: r.error, retryAfterSec: r.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(r.retryAfterSec) } },
    );
  }
  return error(STATUS[r.error], r.error);
}
