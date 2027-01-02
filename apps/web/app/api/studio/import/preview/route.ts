import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { youtubeSync } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ playlist: z.string().max(500) });

/** Что найдётся в плейлисте YouTube — перед тем как сохранить правило. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await youtubeSync().preview(body.data.playlist);
  return r.ok ? json(r) : failure(r.error);
}
