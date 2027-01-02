import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { meGuard, refusal } from '@/server/me-route';
import { notifyActor } from '@/server/notifications';
import { notifications } from '@/server/services';

// адрес подписки — в теле, не в адресе запроса: он не попадает в журналы сервера
const Endpoint = z.string().min(1).max(2000);
const Input = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('subscribe'),
    endpoint: Endpoint,
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
  z.object({ action: z.literal('unsubscribe'), endpoint: Endpoint }),
  z.object({ action: z.literal('check'), endpoint: Endpoint }),
  // браузер сам сменил подписку: перенос — только своей (старый адрес обязателен)
  z.object({
    action: z.literal('resubscribe'),
    oldEndpoint: Endpoint,
    endpoint: Endpoint,
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
  // выключить push на других своих устройствах; endpoint — этот браузер, он остаётся
  z.object({ action: z.literal('unsubscribe_others'), endpoint: Endpoint.optional() }),
]);

/**
 * Push в этом браузере: включить, выключить, узнать, включён ли, перенести
 * сменившуюся подписку, выключить на других устройствах (notify.subscribe).
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await meGuard(request, 'notify.subscribe');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 4000);
  if (!body.ok) return body.response;
  const actor = notifyActor(auth.user);
  const n = notifications();
  const a = body.data;
  if (a.action === 'check')
    return json({ ok: true, subscribed: await n.device(actor, a.endpoint) });
  if (a.action === 'unsubscribe_others') {
    const r = await n.unsubscribeOthers(actor, a.endpoint ?? null);
    return r.ok ? json({ ok: true, removed: r.removed }) : refusal(r);
  }
  const r =
    a.action === 'subscribe'
      ? await n.subscribe(actor, { endpoint: a.endpoint, ...a.keys })
      : a.action === 'resubscribe'
        ? await n.resubscribe(actor, {
            oldEndpoint: a.oldEndpoint,
            endpoint: a.endpoint,
            ...a.keys,
          })
        : await n.unsubscribe(actor, a.endpoint);
  return r.ok ? json({ ok: true }) : refusal(r);
}
