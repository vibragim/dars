import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { attachments } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** seen — версия файла (updatedAt), которую преподаватель видел, когда нажимал «Подтвердить». */
const Input = z.object({ seen: z.iso.datetime() }).strict();

/** Подтвердить материал помощника: после этого его видят слушатели (только преподаватель). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.publish');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await attachments().verify(auth.user.userId, id.data, new Date(body.data.seen));
  return r.ok ? json(r) : failure(r.error);
}
