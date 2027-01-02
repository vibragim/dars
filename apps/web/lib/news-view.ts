import { zoneName } from './zone-time';

/**
 * Начало эфира словами по времени зоны: «26 декабря в 19:30» и пояс кратко
 * («Москва»). Год — только если эфир не в этом году.
 */
export function liveWhen(
  at: Date,
  zone: string,
  locale: string,
  now = new Date(),
): { when: string; zone: string } {
  const year = (d: Date) =>
    new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' }).format(d);
  const when = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: 'numeric',
    month: 'long',
    ...(year(at) === year(now) ? {} : { year: 'numeric' as const }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
  return { when, zone: zoneName(zone, locale, at, 'short') };
}

/** День (публикации, попытки, срока) по времени зоны: «24 декабря»; не этот год — с годом. */
export function postDay(at: Date, zone: string, locale: string, now = new Date()): string {
  const year = (d: Date) =>
    new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' }).format(d);
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: 'numeric',
    month: 'long',
    ...(year(at) === year(now) ? {} : { year: 'numeric' as const }),
  }).format(at);
}

/**
 * Начало длинного текста для ленты: не дольше max знаков, обрезано по слову,
 * абзацы сохранены. Короткий текст — как есть.
 */
export function shorten(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = chars.slice(0, max).join('');
  const space = head.search(/\s\S*$/);
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}
