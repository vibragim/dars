import { missingCovers } from '@/server/cover-pack';
import { error, json } from '@/server/http';
import { db, storage } from '@/server/services';
import { studioGuard } from '@/server/studio-route';

/** Сколько обложек браузер переносит за один раз. */
const PER_VISIT = 40;

/** Каких обложек YouTube нет в хранилище: их донесёт браузер команды (ADR 0031). */
export async function GET(request: Request): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const s = storage();
  if (!s) return error(503, 'storage_not_configured');
  const missing = (await missingCovers(db(), s)).filter((c) => c.source === 'youtube');
  return json({ covers: missing.slice(0, PER_VISIT).map(({ id, url }) => ({ id, url })) });
}
