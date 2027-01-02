import { pickText } from '@it/shared';
import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { studio } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({
  title: z.string().max(300),
  collectionId: z.uuid().nullable(),
  assetId: z.uuid(),
});

/** Создать черновик аудиоурока из загруженного файла. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await studio().createAudioLesson(auth.user.userId, body.data);
  return r.ok ? json(r, { status: 201 }) : failure(r.error);
}

const FOUND = 20;

/** Поиск уроков для «Добавить урок» на странице плейлиста. */
export async function GET(request: Request): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const notIn = z.uuid().safeParse(params.get('notIn'));
  // нулевой знак база не принимает
  const query = (params.get('q') ?? '').replaceAll('\0', '').trim();
  const [ctx, found] = await Promise.all([
    getTextContext(),
    studio().list(
      { ...(query ? { query } : {}), ...(notIn.success ? { notIn: notIn.data } : {}) },
      FOUND + 1,
    ),
  ]);
  return json({
    ok: true,
    more: found.length > FOUND,
    items: found.slice(0, FOUND).map((i) => ({
      id: i.id,
      title: pickText(i.title, ctx.locale, ctx.main),
      status: i.status,
    })),
  });
}
