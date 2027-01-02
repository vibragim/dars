import 'server-only';
import type { Permission } from '@it/shared';
import { error } from '../http';
import { isAllowed } from './authorize';
import { currentUser } from './cookies';
import type { SessionUser } from './session';

/**
 * Проверка права в обработчике. Вызывать в каждом обработчике, который
 * что-то меняет или отдаёт закрытые данные.
 */
export async function requirePermission(
  permission: Permission,
): Promise<{ ok: true; user: SessionUser | null } | { ok: false; response: Response }> {
  const user = await currentUser();
  if (isAllowed(user, permission)) return { ok: true, user };
  return { ok: false, response: error(user ? 403 : 401, user ? 'forbidden' : 'unauthorized') };
}

/** Любое из прав: например, поиск урока для опроса или теста. */
export async function requireAnyPermission(
  permissions: readonly Permission[],
): Promise<{ ok: true; user: SessionUser | null } | { ok: false; response: Response }> {
  const user = await currentUser();
  if (permissions.some((permission) => isAllowed(user, permission))) return { ok: true, user };
  return { ok: false, response: error(user ? 403 : 401, user ? 'forbidden' : 'unauthorized') };
}

export async function requireUser(): Promise<
  { ok: true; user: SessionUser } | { ok: false; response: Response }
> {
  const user = await currentUser();
  return user ? { ok: true, user } : { ok: false, response: error(401, 'unauthorized') };
}

/**
 * Управление самим входом: пароль, устройства. Команде сначала нужен код приложения,
 * иначе узнавший один только пароль сменил бы его и выгнал преподавателя.
 */
export async function requireConfirmedUser(): ReturnType<typeof requireUser> {
  const auth = await requireUser();
  if (auth.ok && !auth.user.mfaSatisfied) return { ok: false, response: error(403, 'forbidden') };
  return auth;
}
