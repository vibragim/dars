import 'server-only';
import { redirect } from 'next/navigation';
import { can, type Permission } from '@it/shared';
import { isAllowed } from './auth/authorize';
import { currentUser } from './auth/cookies';
import type { SessionUser } from './auth/session';
import { loginHere } from './page-path';

/**
 * Страница кабинета: гостя — на вход, слушателя — в его собственные настройки;
 * члену команды без права — null (страница покажет «нет доступа»).
 */
export async function studioUser(
  permission: Permission = 'content.edit',
): Promise<SessionUser | null> {
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  if (user.role === 'listener') redirect('/me');
  // право у роли есть, но код приложения ещё не введён — туда, где его вводят
  if (!user.mfaSatisfied && can(user.role, permission)) {
    const back = (await loginHere()).split('?')[1];
    redirect(`/me${back ? `?${back}` : ''}`);
  }
  return isAllowed(user, permission) ? user : null;
}
