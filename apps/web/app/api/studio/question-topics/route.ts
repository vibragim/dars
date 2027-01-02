import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ title: z.string().max(200) });

/** Новая тема ответов (question.answer). */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'question.answer');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await questions().createTopic(questionActor(auth.user), body.data.title);
  return r.ok ? json(r) : failure(r.error);
}
