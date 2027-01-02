/** 754 → «12:34», 3723 → «1:02:03». */
export function formatDuration(totalSec: number | null | undefined): string | null {
  if (totalSec == null || !Number.isFinite(totalSec) || totalSec < 0) return null;
  const s = Math.floor(totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Параметр ?t= из ссылки «с этого места»: секунды или «12m34s», иначе 0. */
export function parseStartTime(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return 0;
  let seconds: number;
  if (/^\d{1,6}$/.test(raw)) seconds = Number(raw);
  else {
    const m = /^(?:(\d{1,2})h)?(?:(\d{1,3})m)?(?:(\d{1,5})s)?$/.exec(raw);
    if (!m || raw === '') return 0;
    seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  }
  return seconds <= 24 * 3600 ? seconds : 0;
}

/** Номер страницы из ?page=: целое от 1, иначе 1. */
export function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = raw && /^\d{1,4}$/.test(raw) ? Number(raw) : 1;
  return n >= 1 ? n : 1;
}

/** Slug из адреса; неверная %-последовательность или нулевой символ — null (404, а не 500). */
export function safeDecode(value: string): string | null {
  try {
    const text = decodeURIComponent(value);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

/**
 * Размер файла на языке страницы: «2,4 МБ», «830 кБ». У чеченского в Intl нет
 * своих единиц (вышло бы «2.4 MB»), а кириллица и запятая — как в русском.
 */
export function formatSize(bytes: number, locale: string): string {
  const mb = bytes / 1024 ** 2;
  const [value, unit] = mb >= 1 ? [mb, 'megabyte'] : [Math.max(1, bytes / 1024), 'kilobyte'];
  return new Intl.NumberFormat(locale === 'ce' ? 'ru' : locale, {
    style: 'unit',
    unit,
    maximumFractionDigits: value < 10 ? 1 : 0,
  }).format(value);
}

/**
 * «24 декабря 2026»: без « г.», которое русский формат ставит сам — в конце
 * предложения выходило «2026 г..». Язык — уже через formatLocale (i18n/messages).
 */
export const longDate = (at: Date, zone: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: zone })
    .format(at)
    .replace(/\s*г\.$/, '');
