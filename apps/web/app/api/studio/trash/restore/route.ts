import { z } from 'zod';
import { pickText } from '@it/shared';
import { json, readBody } from '@/server/http';
import { trash } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { failure, studioGuard } from '@/server/studio-route';
import { trashActor } from '@/server/trash-actor';

const Input = z.object({ kind: z.enum(['lesson', 'playlist']), id: z.uuid() });

/** Вернуть из корзины. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const actor = trashActor(auth.user);
  if (!actor) return failure('forbidden');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await trash().restore(actor, body.data.kind, body.data.id);
  if (r.ok) return json(r);
  if (r.error === 'video_in_use') {
    const ctx = await getTextContext();
    return failure(r.error, {
      lesson: { id: r.lesson.id, title: pickText(r.lesson.title, ctx.locale, ctx.main) },
    });
  }
  return failure(r.error);
}
