import 'server-only';
import { redirect } from 'next/navigation';
import { can } from '@it/shared';
import { isAllowed } from './auth/authorize';
import { currentUser } from './auth/cookies';
import type { SessionUser } from './auth/session';
import { loginHere } from './page-path';

/**
 * Страница вопросов в кабинете (question.moderate: преподаватель и модератор):
 * гостя — на вход; члену команды без кода приложения — туда, где его вводят;
 * без права — null (страница покажет «нет доступа»).
 */
export async function questionStaff(): Promise<SessionUser | null> {
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  if (!user.mfaSatisfied && can(user.role, 'question.moderate')) {
    const back = (await loginHere()).split('?')[1];
    redirect(`/me${back ? `?${back}` : ''}`);
  }
  return isAllowed(user, 'question.moderate') ? user : null;
}

/** Дата ГГГГ-ММ-ДД в часовом поясе сайта через days дней. */
export function siteDate(zone: string, days = 0, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
    new Date(now.getTime() + days * 86_400_000),
  );
}
