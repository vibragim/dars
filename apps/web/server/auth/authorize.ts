import { can, requiresMfa, type Permission, type Role } from '@it/shared';
import type { SessionUser } from './session';

/**
 * Действующая роль: гость без сессии; член команды без пройденного TOTP
 * получает только права слушателя, пока не введёт код.
 */
export function effectiveRole(user: Pick<SessionUser, 'role' | 'mfaSatisfied'> | null): Role {
  if (!user) return 'guest';
  if (requiresMfa(user.role) && !user.mfaSatisfied) return 'listener';
  return user.role;
}

export function isAllowed(
  user: Pick<SessionUser, 'role' | 'mfaSatisfied'> | null,
  permission: Permission,
): boolean {
  return can(effectiveRole(user), permission);
}
