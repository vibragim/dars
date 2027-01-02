import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { youtubeKey } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** Проверить и сохранить ключ YouTube. Обратно ключ никогда не отдаётся. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'settings.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, z.object({ key: z.string().max(200) }));
  if (!body.ok) return body.response;
  const r = await youtubeKey().save(auth.user.userId, body.data.key);
  // «плейлист не найден» здесь не бывает: 404 от Google — это сбой
  return r.ok ? json(r) : failure(r.error === 'not_found' ? 'unavailable' : r.error);
}

export async function DELETE(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'settings.manage');
  if (!auth.ok) return auth.response;
  await youtubeKey().remove(auth.user.userId);
  return json({ ok: true });
}
