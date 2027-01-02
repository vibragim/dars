import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { meGuard, refusal } from '@/server/me-route';
import { notifyActor } from '@/server/notifications';
import { notifications } from '@/server/services';

const Input = z
  .object({
    email: z.boolean(),
    news: z.boolean(),
    lessons: z.boolean(),
    reviews: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0);

/** Свои уведомления: письма и темы (notify.subscribe, все вошедшие). */
export async function PATCH(request: Request): Promise<Response> {
  const auth = await meGuard(request, 'notify.subscribe');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 500);
  if (!body.ok) return body.response;
  const r = await notifications().update(notifyActor(auth.user), body.data);
  return r.ok ? json({ ok: true, settings: r.settings }) : refusal(r);
}
