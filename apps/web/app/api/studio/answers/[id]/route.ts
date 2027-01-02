import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { seenAt } from '@/server/poll-quiz-input';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Patch = z
  .object({
    visibility: z.enum(['public', 'private']).optional(),
    body: z.string().max(40_000).optional(),
    questionText: z.string().max(8000).optional(),
    topicId: z.uuid().nullable().optional(),
    seen: z.iso.datetime().optional(),
  })
  .refine(
    (p) => Object.entries(p).some(([name, v]) => name !== 'seen' && v !== undefined),
    'nothing to change',
  );

/**
 * Изменить ответ (question.answer — только преподаватель): текст, вопрос для
 * читателей, тему; visibility: private — снять с публикации (номер остаётся).
 * seen — версия ответа, с которой открыли форму (ADR 0022).
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'question.answer');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Patch, 64_000);
  if (!body.ok) return body.response;
  const { seen, ...fields } = body.data;
  const patch = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
  const r = await questions().updateAnswer(questionActor(auth.user), id.data, patch, {
    seen: seenAt(seen),
  });
  return r.ok ? json(r) : failure(r.error);
}
