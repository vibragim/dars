import { pickText } from '@it/shared';
import { json } from '@/server/http';
import { searchPlaces } from '@/server/places';
import { db } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { studioGuard } from '@/server/studio-route';

/** Поиск урока или плейлиста для опроса и теста: по словам названия. */
export async function GET(request: Request): Promise<Response> {
  const auth = await studioGuard(request, ['poll.create', 'quiz.create']);
  if (!auth.ok) return auth.response;
  const q = new URL(request.url).searchParams.get('q') ?? '';
  const [found, ctx] = await Promise.all([searchPlaces(db(), q.slice(0, 100)), getTextContext()]);
  return json({
    ok: true,
    // название — на языке кабинета, как в остальных списках
    places: found.map((p) => ({
      kind: p.kind,
      id: p.id,
      published: p.published,
      title: pickText(p.title, ctx.locale, ctx.main),
    })),
  });
}
