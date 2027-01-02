import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { NewsBody } from '@/server/news-input';
import { newsActor } from '@/server/news-posts';
import { details, seenAt, WithPublish } from '@/server/poll-quiz-input';
import { newsPosts } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Action = z.discriminatedUnion('action', [
  // seen — версия записи, которую видел публикующий или сообщающий (ADR 0020, 0026)
  z.object({ action: z.literal('publish'), seen: z.iso.datetime() }),
  z.object({ action: z.literal('unpublish') }),
  z.object({ action: z.literal('notify'), seen: z.iso.datetime() }),
]);

type Ctx = { params: Promise<{ id: string }> };

/** Вход — announcement.publish; сообщить подписчикам — только преподаватель (проверяет сервис). */
async function start(request: Request, { params }: Ctx) {
  const auth = await studioGuard(request, 'announcement.publish');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false as const, response: failure('not_found') };
  return { ok: true as const, actor: newsActor(auth.user), id: id.data };
}

const reply = (r: { ok: true; recipients?: number } | { ok: false; error: string }) => {
  if (r.ok) return json(r.recipients === undefined ? { ok: true } : r);
  const { code, extra } = details(r);
  return failure(code, extra);
};

/**
 * Правка записи целиком (и опубликованной); publish: true — и сразу опубликовать
 * черновик, notify: true — и тем же действием сообщить подписчикам.
 */
const Edit = NewsBody.extend({ ...WithPublish.shape, notify: z.boolean().optional() });

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, Edit, 30_000);
  if (!body.ok) return body.response;
  const { publish, notify, seen, ...post } = body.data;
  return reply(
    await newsPosts().update(s.actor, s.id, post, {
      publish: publish === true,
      notify: notify === true,
      seen: seenAt(seen),
    }),
  );
}

/** Опубликовать, снять с сайта, сообщить подписчикам. */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, Action, 1000);
  if (!body.ok) return body.response;
  const n = newsPosts();
  const a = body.data;
  return reply(
    a.action === 'publish'
      ? await n.publish(s.actor, s.id, new Date(a.seen))
      : a.action === 'unpublish'
        ? await n.unpublish(s.actor, s.id)
        : await n.notify(s.actor, s.id, new Date(a.seen)),
  );
}

/** Удалить запись; ещё не отправленные уведомления о ней — тоже. */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  return reply(await newsPosts().remove(s.actor, s.id));
}
