import { z } from 'zod';
import { error, json } from '@/server/http';
import { meGuard, refusal } from '@/server/me-route';
import { notifyActor } from '@/server/notifications';
import { notifications } from '@/server/services';

type Ctx = { params: Promise<{ id: string }> };

async function start(request: Request, { params }: Ctx) {
  const auth = await meGuard(request, 'notify.subscribe');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false as const, response: error(404, 'not_found') };
  return { ok: true as const, actor: notifyActor(auth.user), id: id.data };
}

/** «Следить за плейлистом»: новые уроки придут в ежедневной сводке. */
export async function PUT(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const n = notifications();
  const r = await n.follow(s.actor, s.id);
  if (!r.ok) return refusal(r);
  // дойдёт ли весть о новом уроке: иначе кнопка подскажет, что включить
  return json({ ok: true, ...(await n.followState(s.actor, s.id)) });
}

/** Больше не следить. */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const s = await start(request, ctx);
  if (!s.ok) return s.response;
  const r = await notifications().unfollow(s.actor, s.id);
  return r.ok ? json({ ok: true, following: false }) : refusal(r);
}
