/**
 * Языки интерфейса, которые умеет платформа. Какие из них включены и какой
 * основной, решает владелец сайта (настройка site.locales).
 */
export const LOCALES = ['ru', 'ce', 'ar'] as const;
export type Locale = (typeof LOCALES)[number];

/** Язык полного набора текстов; из него берётся всё, что не переведено. */
export const BASE_LOCALE: Locale = 'ru';

/** Название языка на нём самом — для переключателя. */
export const LOCALE_NAMES: Record<Locale, string> = {
  ru: 'Русский',
  ce: 'Нохчийн',
  ar: 'العربية',
};

const RTL_LOCALES: ReadonlySet<Locale> = new Set(['ar']);

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function directionOf(locale: Locale): 'ltr' | 'rtl' {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr';
}

/** Текст на нескольких языках; заполнен хотя бы один. */
export type LocalizedText = Partial<Record<Locale, string>>;

/** Текст на нужном языке, иначе на основном, иначе на любом заполненном. */
export function pickText(
  text: LocalizedText | null | undefined,
  locale: Locale,
  defaultLocale: Locale = BASE_LOCALE,
): string {
  if (!text) return '';
  return text[locale] || text[defaultLocale] || LOCALES.map((l) => text[l]).find(Boolean) || '';
}
