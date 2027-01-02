import { z } from 'zod';
import { requireConfirmedUser } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { endOtherSessions } from '@/server/auth/session';
import { json, readBody } from '@/server/http';
import { db } from '@/server/services';

/** id — одно устройство, null — все, кроме этого. */
const Input = z.strictObject({
  id: z
    .string()
    .regex(/^[\w-]{43}$/)
    .nullable(),
});

/** Выйти из аккаунта на других устройствах. */
export async function DELETE(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requireConfirmedUser();
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  await endOtherSessions(db(), auth.user, body.data.id);
  return json({ ok: true });
}
