import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { youtubeSync } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

type Params = { params: Promise<{ id: string }> };
const Input = z.object({ action: z.enum(['enable', 'disable', 'check', 'show']) });

async function guard(request: Request, params: Params['params']) {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false as const, response: failure('not_found') };
  const actor = { userId: auth.user.userId, canPublish: isAllowed(auth.user, 'content.publish') };
  return { ok: true as const, id: id.data, actor };
}

/** Включить, выключить, «проверить сейчас» или открыть плейлист слушателям (преподаватель). */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const g = await guard(request, params);
  if (!g.ok) return g.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const sync = youtubeSync();
  if (body.data.action === 'check') {
    return (await sync.checkNow(g.id)) ? json({ ok: true }) : failure('not_found');
  }
  if (body.data.action === 'show') {
    const r = await sync.showCollection(g.actor, g.id);
    return r.ok ? json(r) : failure(r.error);
  }
  const r = await sync.setEnabled(g.actor, g.id, body.data.action === 'enable');
  return r.ok ? json(r) : failure(r.error);
}

/** Удалить правило. Уже добавленные уроки остаются на сайте. */
export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  const g = await guard(request, params);
  if (!g.ok) return g.response;
  return (await youtubeSync().deleteRule(g.actor, g.id))
    ? json({ ok: true })
    : failure('not_found');
}
