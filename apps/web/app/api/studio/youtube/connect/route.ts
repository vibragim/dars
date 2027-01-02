import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { youtubeSync } from '@/server/services';
import { studioGuard } from '@/server/studio-route';

const Input = z.object({
  playlists: z
    .array(z.object({ id: z.string().max(64), title: z.string().max(300) }))
    .min(1)
    .max(500),
});

/**
 * Связать выбранные плейлисты с сайтом. У преподавателя уроки публикуются
 * сразу, у помощника приходят черновиками (ADR 0010).
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 200_000);
  if (!body.ok) return body.response;
  const canPublish = isAllowed(auth.user, 'content.publish');
  let connected = 0;
  const failed: string[] = [];
  for (const p of body.data.playlists) {
    const r = await youtubeSync().createRule(
      { userId: auth.user.userId, canPublish },
      {
        playlist: p.id,
        collectionId: null,
        title: p.title.trim() || p.id,
        numbering: 'release',
        publishMode: canPublish ? 'publish' : 'draft',
      },
    );
    // уже связан (например, во второй вкладке) — это тоже успех
    if (r.ok || r.error === 'rule_exists') connected += 1;
    else failed.push(p.title);
  }
  return json({ ok: true, connected, failed });
}
