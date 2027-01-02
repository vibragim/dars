import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { details, FormKey, QUIZ_BODY_CHARS, QuizBody } from '@/server/poll-quiz-input';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ quiz: QuizBody, publish: z.boolean(), key: FormKey });

/**
 * Новый тест. Черновик — quiz.create (teacher, editor, assistant); сразу
 * опубликовать — только teacher (quiz.publish), это проверяет сервис.
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'quiz.create');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, QUIZ_BODY_CHARS);
  if (!body.ok) return body.response;
  const r = await quizzes().create(quizActor(auth.user), body.data.quiz, {
    publish: body.data.publish,
    key: body.data.key?.toLowerCase(),
  });
  if (r.ok) return json({ ok: true, id: r.id });
  const { code, extra } = details(r);
  return failure(code, extra);
}
