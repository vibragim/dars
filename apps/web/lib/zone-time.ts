/**
 * Время в часовом поясе сайта без библиотек: через Intl. Сутки в поясе — от 23
 * до 25 часов (переход на летнее время), поэтому смещение считается в искомый
 * момент, а не «сейчас».
 */

/**
 * Название пояса словами на языке экрана: «Москва, стандартное время»; кратко
 * (short) — «Москва».
 */
export function zoneName(
  zone: string,
  locale: string,
  at = new Date(),
  style: 'long' | 'short' = 'long',
): string {
  const timeZoneName = style === 'short' ? 'shortGeneric' : 'long';
  const part = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName');
  return part?.value ?? zone;
}

/** Дата ГГГГ-ММ-ДД по времени зоны. */
export const dateIn = (zone: string, at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at);

/** Момент «день, час:00» по времени зоны; день вне месяца Date.UTC переносит сам. */
export function zonedHour(zone: string, y: number, m: number, d: number, hour: number): Date {
  const wall = Date.UTC(y, m - 1, d, hour);
  const first = wall - zoneOffset(zone, wall);
  // в день перехода на летнее время смещение в искомый момент может быть другим
  return new Date(wall - zoneOffset(zone, first));
}

/**
 * Момент «день ЧЧ:ММ» по времени зоны. Время из «дыры» перевода часов вперёд
 * сдвигается на час позже, из повтора при переводе назад берётся первое.
 */
export function zonedTime(zone: string, date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const first = wall - zoneOffset(zone, wall);
  return new Date(wall - zoneOffset(zone, first));
}

/** Время ЧЧ:ММ по времени зоны. */
export const timeIn = (zone: string, at: Date): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);

/** Время ЧЧ:ММ — настоящее время суток. */
export const isClockTime = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Насколько время зоны впереди UTC в момент t (мс). */
export function zoneOffset(zone: string, t: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(t));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - (t - (t % 1000));
}

const DAY_MS = 86_400_000;

/** День ГГГГ-ММ-ДД плюс days календарных дней. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Начало дня ГГГГ-ММ-ДД по времени зоны — первый его момент. Обычно это
 * полночь. Где часы переводят вперёд ровно в 00:00 (Чили, Египет, Куба),
 * полуночи нет и день начинается с перевода; где назад в 00:00 (Ливан) —
 * с полуночи по новому времени.
 */
export function dayStart(zone: string, date: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d);
  // смещения до и после перевода часов, если он рядом с этим днём
  const candidates = [
    ...new Set([zoneOffset(zone, wall - DAY_MS), zoneOffset(zone, wall + DAY_MS)]),
  ]
    .map((offset) => wall - offset)
    .sort((a, b) => a - b);
  const first = candidates.find((t) => dateIn(zone, new Date(t)) >= date);
  return new Date(first ?? candidates.at(-1)!);
}

/** Конец дня ГГГГ-ММ-ДД по времени зоны — начало следующего дня. */
export function dayEnd(zone: string, date: string): Date {
  return dayStart(zone, addDays(date, 1));
}

/** Дата ГГГГ-ММ-ДД — настоящая дата календаря. */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}
