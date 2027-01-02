import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { questionActor, type AskError } from '@/server/questions';
import { questions } from '@/server/services';

const Input = z.object({
  // сам вопрос — до 2000 символов после очистки; запас — на пробелы и переносы
  text: z.string().max(8000),
  /** Сообщить на почту, когда ответят. Без этого связь «вопрос → автор» не хранится вовсе. */
  notify: z.boolean(),
  /** Ключ формы: повтор после обрыва связи не создаст второй вопрос (ADR 0022). */
  key: z.uuidv4().optional(),
});

const STATUS: Record<AskError, number> = {
  already_sent: 409,
  key_taken: 409,
  forbidden: 403,
  unverified: 403,
  too_short: 400,
  too_long: 400,
  closed: 409,
  module_off: 404,
  not_configured: 503,
  too_many: 429,
};

/**
 * Задать вопрос преподавателю (question.ask, ADR 0018). Автор скрыт: ответ
 * не содержит ни id вопроса, ни id автора; вопрос виден в «Мои вопросы».
 */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('question.ask');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const body = await readBody(request, Input, 20_000);
  if (!body.ok) return body.response;
  const r = await questions().ask(questionActor(auth.user), body.data.text, {
    notify: body.data.notify,
    key: body.data.key?.toLowerCase(),
  });
  if (r.ok) return json({ ok: true });
  if (r.error === 'too_many') {
    const retryAfterSec = r.retryAfterSec ?? 60;
    return json(
      { ok: false, error: r.error, retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
    );
  }
  return error(STATUS[r.error], r.error);
}
