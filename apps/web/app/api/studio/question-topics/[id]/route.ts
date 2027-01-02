import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { questionActor } from '@/server/questions';
import { questions } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ title: z.string().max(200) });
type Ctx = { params: Promise<{ id: string }> };

/** Переименовать тему (question.answer). */
export async function PATCH(request: Request, { params }: Ctx): Promise<Response> {
  const auth = await studioGuard(request, 'question.answer');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await questions().renameTopic(questionActor(auth.user), id.data, body.data.title);
  return r.ok ? json(r) : failure(r.error);
}

/** Удалить тему: ответы остаются, без темы (question.answer). */
export async function DELETE(request: Request, { params }: Ctx): Promise<Response> {
  const auth = await studioGuard(request, 'question.answer');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await questions().deleteTopic(questionActor(auth.user), id.data);
  return r.ok ? json(r) : failure(r.error);
}
