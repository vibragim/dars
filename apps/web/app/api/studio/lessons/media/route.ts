import { z } from 'zod';
import { json } from '@/server/http';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Ids = z.array(z.uuid()).min(1).max(100);

/** Обработаны ли файлы только что добавленных уроков (?ids=…,…). */
export async function GET(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const ids = Ids.safeParse((new URL(request.url).searchParams.get('ids') ?? '').split(','));
  if (!ids.success) return failure('invalid');
  return json({ ok: true, items: await studio().mediaOf(ids.data) });
}
