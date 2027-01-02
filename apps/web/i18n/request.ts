import { headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { inCabinet } from '@/lib/cabinet-nav';
import { getLocale } from '@/server/prefs';
import { getSite, getUiOverrides } from '@/server/site-config';
import { buildMessages, CABINET_LOCALE, formatLocale } from './messages';

/** Язык — из cookie (без префикса в адресе); тексты — файлы + правки конструктора. */
export default getRequestConfig(async () => {
  const locale = await getLocale();
  const messages = buildMessages(locale, await getUiOverrides());
  const path = ((await headers()).get('x-page-path') ?? '').split('?')[0] ?? '';
  return {
    locale: inCabinet(path) ? CABINET_LOCALE : formatLocale(locale),
    messages,
    timeZone: (await getSite())['site.time_zone'],
  };
});
