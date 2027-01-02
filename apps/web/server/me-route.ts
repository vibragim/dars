import 'server-only';
import type { Permission } from '@it/shared';
import { requirePermission } from './auth/guard';
import { rejectCrossSite } from './auth/route-helpers';
import type { SessionUser } from './auth/session';
import { error, json } from './http';

/** Свой раздел слушателя: свой сайт, вход и право. */
export async function meGuard(
  request: Request,
  permission: Permission,
): Promise<{ ok: true; user: SessionUser } | { ok: false; response: Response }> {
  const denied = rejectCrossSite(request);
  if (denied) return { ok: false, response: denied };
  const auth = await requirePermission(permission);
  if (!auth.ok) return auth;
  if (!auth.user) return { ok: false, response: error(401, 'unauthorized') };
  return { ok: true, user: auth.user };
}

const STATUS: Record<string, number> = {
  forbidden: 403,
  not_found: 404,
  no_email: 409,
  limit: 409,
  bad_endpoint: 400,
  bad_keys: 400,
};

/** Ответ на отказ сервиса; частые запросы — 429 с Retry-After. */
export function refusal(r: { ok: false; error: string; retryAfterSec?: number }): Response {
  if (r.error === 'too_many') {
    const wait = String(r.retryAfterSec ?? 60);
    return json(
      { ok: false, error: 'too_many', retryAfterSec: r.retryAfterSec ?? 60 },
      { status: 429, headers: { 'Retry-After': wait } },
    );
  }
  return error(STATUS[r.error] ?? 400, r.error);
}
