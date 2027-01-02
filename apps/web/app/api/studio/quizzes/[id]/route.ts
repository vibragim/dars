import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { details, QUIZ_BODY_CHARS, QuizBody, seenAt, WithPublish } from '@/server/poll-quiz-input';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Action = z.discriminatedUnion('action', [
  // seen — версия черновика, которую видел преподаватель (ADR 0019)
  z.object({ action: z.literal('publish'), seen: z.iso.datetime() }),
  z.object({ action: z.literal('unpublish') }),
]);

type Ctx = { params: Promise<{ id: string }> };

/** Вход — для создающих тесты (quiz.create); публикует и правит опубликованный teacher — проверяет сервис. */
async function start(request: Request, { params }: Ctx) {
  const auth = await studioGuard(request, 'quiz.create');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false as const, response: failure('not_found') };
  return { ok: true as const, actor: quizActor(auth.user), id: id.data };
}

const reply = (r: { ok: true } | { ok: false; error: string }) => {
  if (r.ok) return json({ ok: true });
  const { code, extra } = details(r);
  return failure(code, extra);
};

/** Черновик — целиком (publish: true — и сразу опубликовать); опубликованный — только тексты. */
export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, QuizBody.extend(WithPublish.shape), QUIZ_BODY_CHARS);
  if (!body.ok) return body.response;
  const { publish, seen, ...quiz } = body.data;
  return reply(
    await quizzes().update(s.actor, s.id, quiz, {
      publish: publish === true,
      seen: seenAt(seen),
    }),
  );
}

/** Опубликовать или снять с публикации. */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, Action, 1000);
  if (!body.ok) return body.response;
  const q = quizzes();
  return reply(
    body.data.action === 'publish'
      ? await q.publish(s.actor, s.id, new Date(body.data.seen))
      : await q.unpublish(s.actor, s.id),
  );
}

/** Удалить вместе с попытками. */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  return reply(await quizzes().remove(s.actor, s.id));
}
