/**
 * Пределы записи «Новостей» (ADR 0020) — одни для формы в кабинете и для
 * сервиса; база проверяет их ещё раз (миграция 0014).
 */
export const NEWS_LIMITS = {
  title: 200,
  body: 5000,
  link: 500,
  /** На сколько дней вперёд можно назначить эфир. */
  maxDays: 366,
} as const;

/** Где идёт эфир — как в базе (live_platform). */
export const LIVE_PLATFORMS = ['telegram', 'youtube', 'vk', 'zoom', 'instagram', 'other'] as const;
export type LivePlatform = (typeof LIVE_PLATFORMS)[number];

/** Эфир считается идущим столько после начала: потом он «прошёл». */
export const LIVE_WINDOW_MS = 3 * 3_600_000;

export type LiveState = 'upcoming' | 'now' | 'past';

/** Скоро, идёт или прошёл — по началу эфира и часам. */
export function liveState(startsAt: Date, now: Date): LiveState {
  const t = now.getTime();
  if (t < startsAt.getTime()) return 'upcoming';
  return t < startsAt.getTime() + LIVE_WINDOW_MS ? 'now' : 'past';
}

/**
 * Ссылка из формы: только https, без пробелов, в пределах длины. Ничего не
 * дописываем: «t.me/канал» без https — ошибка с подсказкой (not_https), а не догадка.
 */
export function cleanLink(
  value: string | null,
):
  { ok: true; link: string | null } | { ok: false; reason: 'bad_link' | 'not_https' | 'too_long' } {
  const link = (value ?? '').trim();
  if (link === '') return { ok: true, link: null };
  if (link.length > NEWS_LIMITS.link) return { ok: false, reason: 'too_long' };
  if (/\s/.test(link)) return { ok: false, reason: 'bad_link' };
  if (!URL.canParse(link)) {
    // «t.me/канал» — ссылка без начала: подсказать, что дописать https://
    const guess = URL.canParse(`https://${link}`) && new URL(`https://${link}`).hostname;
    return { ok: false, reason: guess && guess.includes('.') ? 'not_https' : 'bad_link' };
  }
  const url = new URL(link);
  if (url.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  if (!url.hostname.includes('.') || url.username || url.password)
    return { ok: false, reason: 'bad_link' };
  return { ok: true, link };
}
