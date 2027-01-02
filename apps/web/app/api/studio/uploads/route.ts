import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { UPLOAD_PURPOSES } from '@/server/media';
import { failure, studioGuard, uploadsOrUnavailable } from '@/server/studio-route';

const Input = z.object({
  name: z.string().max(1000),
  size: z.number().int().positive(),
  mime: z.string().max(200),
  /** Звук урока (по умолчанию) или материал: PDF, Word. */
  purpose: z.enum(UPLOAD_PURPOSES).optional(),
});

/** Начать загрузку частями: звук урока или материал к уроку и плейлисту. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const svc = uploadsOrUnavailable();
  if (!svc.ok) return svc.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await svc.uploads.start(auth.user.userId, body.data);
  return r.ok ? json(r, { status: 201 }) : failure(r.error);
}
