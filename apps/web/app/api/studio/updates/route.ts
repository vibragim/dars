import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { siteUpdates } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start') }),
  z.strictObject({ action: z.literal('auto'), auto: z.boolean() }),
]);

/** Ход обновления: страница «Обновления» спрашивает, пока оно идёт. */
export async function GET(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'settings.manage');
  if (!auth.ok) return auth.response;
  return json({ ok: true, update: await siteUpdates().get() });
}

/** Обновить сейчас или включить обновление само (преподаватель, администратор). */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'settings.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r =
    body.data.action === 'start'
      ? await siteUpdates().request(auth.user.userId)
      : await siteUpdates().setAuto(auth.user.userId, body.data.auto);
  return r.ok ? json(r) : failure(r.error);
}
