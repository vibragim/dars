import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { details, PollBody, seenAt, WithPublish } from '@/server/poll-quiz-input';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Action = z.discriminatedUnion('action', [
  // seen — версия черновика, которую видел публикующий (ADR 0019)
  z.object({ action: z.literal('publish'), seen: z.iso.datetime() }),
  z.object({ action: z.literal('unpublish') }),
  z.object({ action: z.literal('close') }),
  // open — шло ли голосование на странице того, кто меняет срок (ADR 0026)
  z.object({
    action: z.literal('reopen'),
    closesOn: z.string().max(10).nullable(),
    open: z.boolean(),
  }),
]);

type Ctx = { params: Promise<{ id: string }> };

/** Вход — для создающих опросы (poll.create); публикуют teacher и editor — проверяет сервис. */
async function start(request: Request, { params }: Ctx) {
  const auth = await studioGuard(request, 'poll.create');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false as const, response: failure('not_found') };
  return { ok: true as const, actor: pollActor(auth.user), id: id.data };
}

const reply = (r: { ok: true } | { ok: false; error: string }) => {
  if (r.ok) return json({ ok: true });
  const { code, extra } = details(r);
  return failure(code, extra);
};

/** Правка черновика целиком; publish: true — и сразу опубликовать. */
export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, PollBody.extend(WithPublish.shape), 30_000);
  if (!body.ok) return body.response;
  const { publish, seen, ...poll } = body.data;
  return reply(
    await polls().update(s.actor, s.id, poll, {
      publish: publish === true,
      seen: seenAt(seen),
    }),
  );
}

/** Опубликовать, снять, завершить, открыть снова. */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const body = await readBody(request, Action, 1000);
  if (!body.ok) return body.response;
  const p = polls();
  const a = body.data;
  return reply(
    a.action === 'publish'
      ? await p.publish(s.actor, s.id, new Date(a.seen))
      : a.action === 'unpublish'
        ? await p.unpublish(s.actor, s.id)
        : a.action === 'close'
          ? await p.close(s.actor, s.id)
          : await p.reopen(s.actor, s.id, a.closesOn, a.open),
  );
}

/** Удалить вместе с голосами. */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  return reply(await polls().remove(s.actor, s.id));
}
