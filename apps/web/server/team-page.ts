import 'server-only';
import { redirect } from 'next/navigation';
import { can, type Permission } from '@it/shared';
import { isAllowed } from './auth/authorize';
import { currentUser } from './auth/cookies';
import type { SessionUser } from './auth/session';
import { loginHere } from './page-path';

/**
 * Страница кабинета, куда пускает любое из прав (например, опросы готовит и
 * помощник без права на уроки). Гостя — на вход, слушателя — в его настройки,
 * члена команды без кода из приложения — туда, где его вводят; без права —
 * null (страница покажет «нет доступа»).
 */
export async function teamUser(permissions: readonly Permission[]): Promise<SessionUser | null> {
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  if (user.role === 'listener') redirect('/me');
  if (!user.mfaSatisfied && permissions.some((p) => can(user.role, p))) {
    const back = (await loginHere()).split('?')[1];
    redirect(`/me${back ? `?${back}` : ''}`);
  }
  return permissions.some((p) => isAllowed(user, p)) ? user : null;
}
