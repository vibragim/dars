import 'server-only';
import { cookies } from 'next/headers';
import { isLocale, type Locale } from '@it/shared';
import { getSite } from './site-config';

export const LOCALE_COOKIE = 'it_locale';
export const THEME_COOKIE = 'it_theme';
export type Theme = 'system' | 'light' | 'dark';

/** Язык из cookie, если он включён на этом сайте, иначе основной язык сайта. */
export async function getLocale(): Promise<Locale> {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locales = (await getSite())['site.locales'];
  return isLocale(value) && locales.enabled.includes(value) ? value : locales.default;
}

export async function getTheme(): Promise<Theme> {
  const value = (await cookies()).get(THEME_COOKIE)?.value;
  return value === 'light' || value === 'dark' ? value : 'system';
}
