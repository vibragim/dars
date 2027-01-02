import { clearSessionCookie, readSessionToken } from '@/server/auth/cookies';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { deleteSession } from '@/server/auth/session';
import { json } from '@/server/http';
import { db } from '@/server/services';

export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const token = await readSessionToken();
  if (token) await deleteSession(db(), token);
  await clearSessionCookie();
  return json({ ok: true });
}
