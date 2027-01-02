'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { liveWhen } from '@/lib/news-view';
import { zoneOffset } from '@/lib/zone-time';

const subscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const noZone = () => null;

/**
 * Начало эфира по часам того, кто смотрит, если его пояс не совпадает с поясом
 * сайта: слушателю в другой стране не нужно пересчитывать «19:30 (Москва)»
 * самому. Пояса посетителя на сервере нет, поэтому строка появляется только в
 * браузере и не сбивает первую отрисовку.
 */
export function LocalTime({ at, zone }: { at: string; zone: string }) {
  const t = useTranslations('news');
  const locale = useLocale();
  const mine = useSyncExternalStore(subscribe, browserZone, noZone);
  if (!mine) return null;
  const start = new Date(at);
  if (zoneOffset(mine, start.getTime()) === zoneOffset(zone, start.getTime())) return null;
  return (
    <p className="text-sm text-ink-2">
      {t('localTime', { when: liveWhen(start, mine, locale).when })}
    </p>
  );
}
