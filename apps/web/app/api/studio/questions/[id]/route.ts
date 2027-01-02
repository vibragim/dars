import { z } from 'zod';
import { cutText } from '@it/shared';
import { json, readBody } from '@/server/http';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Action = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('answer'),
    visibility: z.enum(['public', 'private']),
    body: z.string().max(40_000),
    questionText: z.string().max(8000).optional(),
    topicId: z.uuid().nullable().optional(),
  }),
  z.object({ action: z.literal('link'), number: z.number().int().min(1).max(2_147_483_647) }),
  /** Есть ли на сайте ответ с таким номером: до вопроса «Привязать?». */
  z.object({ action: z.literal('find'), number: z.number().int().min(1).max(2_147_483_647) }),
  z.object({ action: z.literal('unlink') }),
  z.object({ action: z.literal('reject') }),
  z.object({ action: z.literal('restore') }),
]);

/**
 * Действия с вопросом в кабинете. Вход — для разбирающих вопросы
 * (question.moderate: преподаватель и модератор); ответить, связать с ответом и
 * отвязать может только преподаватель (question.answer) — это проверяет сервис.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'question.moderate');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Action, 64_000);
  if (!body.ok) return body.response;
  const actor = questionActor(auth.user);
  const q = questions();
  const a = body.data;
  if (a.action === 'find') {
    const answer = await q.publicAnswer(a.number);
    return answer
      ? json({ ok: true, questionText: cutText(answer.questionText, 300) })
      : failure('answer_not_found');
  }
  const r =
    a.action === 'answer'
      ? await q.answer(actor, id.data, {
          visibility: a.visibility,
          body: a.body,
          questionText: a.questionText,
          topicId: a.topicId,
        })
      : a.action === 'link'
        ? await q.link(actor, id.data, a.number)
        : a.action === 'unlink'
          ? await q.unlink(actor, id.data)
          : await q.setStatus(actor, id.data, a.action === 'reject' ? 'rejected' : 'new');
  return r.ok ? json(r) : failure(r.error);
}
