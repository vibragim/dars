import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { siteEditor } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** Вернуть настройки сайта к сохранённому снимку. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'site.configure');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, z.object({ id: z.uuid() }));
  if (!body.ok) return body.response;
  const r = await siteEditor().restore(auth.user.userId, body.data.id);
  return r.ok ? json(r) : failure(r.error);
}
