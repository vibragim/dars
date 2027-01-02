import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { attachmentActor } from '@/server/attachments';
import { attachments } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Patch = z.union([
  z.object({ title: z.string().max(1000) }).strict(),
  z.object({ move: z.enum(['up', 'down']) }).strict(),
]);

type Params = { params: Promise<{ id: string }> };

/**
 * Переименовать материал или сдвинуть его в списке (команда, content.edit).
 * Подтверждённый материал переименовывает только преподаватель (сервис и триггер БД).
 */
export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Patch);
  if (!body.ok) return body.response;
  const actor = attachmentActor(auth.user);
  const r =
    'title' in body.data
      ? await attachments().rename(actor, id.data, body.data.title)
      : await attachments().move(id.data, body.data.move);
  return r.ok ? json(r) : failure(r.error);
}

/**
 * Удалить материал вместе с файлом. Подтверждённый — только преподаватель;
 * неподтверждённый — преподаватель или автор с правом content.trash_own_draft.
 */
export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await attachments().remove(attachmentActor(auth.user), id.data);
  return r.ok ? json(r) : failure(r.error);
}
