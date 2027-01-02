import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json } from '@/server/http';
import { telegramLink } from '@/server/services';

/** POST — получить ссылку на бота для привязки; DELETE — отвязать. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('progress.sync');
  if (!auth.ok || !auth.user) return auth.ok ? error(401, 'unauthorized') : auth.response;
  const service = telegramLink();
  if (!service) return error(503, 'telegram_not_configured');
  return json({ ok: true, ...(await service.createLink(auth.user.userId)) });
}

export async function DELETE(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('progress.sync');
  if (!auth.ok || !auth.user) return auth.ok ? error(401, 'unauthorized') : auth.response;
  const service = telegramLink();
  if (!service) return error(503, 'telegram_not_configured');
  await service.unlink({ userId: auth.user.userId });
  return json({ ok: true });
}
