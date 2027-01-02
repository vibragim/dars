import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ open: z.boolean(), until: z.iso.date().nullable() });

/** Приём вопросов: открыт, закрыт или закрыт до даты (question.moderate). */
export async function PUT(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'question.moderate');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await questions().setIntake(questionActor(auth.user), body.data);
  return r.ok ? json(r) : failure(r.error);
}
