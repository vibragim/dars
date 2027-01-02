import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { attachmentActor } from '@/server/attachments';
import { attachments } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z
  .object({
    assetId: z.uuid(),
    lessonId: z.uuid().optional(),
    collectionId: z.uuid().optional(),
    title: z.string().max(1000).optional(),
  })
  .refine((v) => (v.lessonId === undefined) !== (v.collectionId === undefined));

/**
 * Прикрепить загруженный PDF или Word к уроку или плейлисту (команда,
 * content.edit). Файл преподавателя виден слушателям сразу, файл помощника —
 * после подтверждения преподавателем (ADR 0013).
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const { assetId, lessonId, collectionId, title } = body.data;
  const r = await attachments().add(
    attachmentActor(auth.user),
    lessonId ? { lessonId } : { collectionId: collectionId! },
    { assetId, ...(title === undefined ? {} : { title }) },
  );
  return r.ok ? json(r, { status: 201 }) : failure(r.error);
}
