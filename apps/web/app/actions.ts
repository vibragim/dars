'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isLocale } from '@it/shared';
import { currentUser } from '@/server/auth/cookies';
import { LOCALE_COOKIE, THEME_COOKIE } from '@/server/prefs';
import { getSite } from '@/server/site-config';
import { saveUserLocale } from '@/server/user-locale';
import { db } from '@/server/services';

const YEAR = 365 * 24 * 3600;

/** Сохранить язык и тему (работает и без JavaScript — обычная форма). */
export async function savePreferences(formData: FormData): Promise<void> {
  const jar = await cookies();
  const locale = formData.get('locale');
  const theme = formData.get('theme');
  const common = {
    path: '/',
    httpOnly: true, // читает только сервер
    sameSite: 'lax' as const,
    maxAge: YEAR,
    secure: process.env.NODE_ENV === 'production',
  };
  if (isLocale(locale) && (await getSite())['site.locales'].enabled.includes(locale)) {
    jar.set(LOCALE_COOKIE, locale, common);
    // письма и push — на том же языке; сбой базы выбору языка на сайте не мешает
    try {
      const user = await currentUser();
      if (user) await saveUserLocale(db(), user.userId, locale);
    } catch (error) {
      console.error('user locale is not saved', (error as Error).name);
    }
  }
  if (theme === 'light' || theme === 'dark' || theme === 'system')
    jar.set(THEME_COOKIE, theme, common);
  redirect('/me');
}
