import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { youtubeKey, youtubeSync } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';
import { fetchChannelPlaylists } from '@/server/youtube-channel';

/** Плейлисты канала; connected — уже связан с сайтом. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, z.object({ channel: z.string().max(500) }));
  if (!body.ok) return body.response;
  const apiKey = await youtubeKey().get();
  if (!apiKey) return failure('key_required');
  const r = await fetchChannelPlaylists(body.data.channel, { fetch, apiKey });
  if (!r.ok) return failure(r.error);
  const rules = await youtubeSync().rules();
  // плейлист сайта в корзине — YouTube можно подключить заново
  const connected = new Set(rules.filter((r) => !r.trashed).map((r) => r.playlistId));
  return json({
    ok: true,
    title: r.title,
    playlists: r.playlists.map((p) => ({ ...p, connected: connected.has(p.id) })),
  });
}
