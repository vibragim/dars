const MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
  ӏ: '', // чеченская палочка
};

/** Латинский slug из русского или чеченского названия. */
export function slugify(title: string, maxLength = 60): string {
  const latin = title
    .toLowerCase()
    .replace(/[ӏi](?=[а-яё])/g, '') // палочку часто пишут латинской I или l перед кириллицей
    .split('')
    .map((ch) => MAP[ch] ?? ch)
    .join('')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return latin.slice(0, maxLength).replace(/-+$/g, '') || 'item';
}

/** «16:59» или «1:02:03» → секунды. */
export function parseDuration(value: string | undefined): number | null {
  if (!value) return null;
  const parts = value.trim().split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    return null;
  }
  return parts.reduce((total, n) => total * 60 + n, 0);
}

const UNIT_DAYS: ReadonlyArray<[RegExp, number]> = [
  [/^(сек|мин|ч)/, 0],
  [/^(дн|день|дня)/, 1],
  [/^нед/, 7],
  [/^мес/, 30],
  [/^(год|лет)/, 365],
];

/** «1 мес. назад» → приблизительная дата относительно даты сбора данных. */
export function approxDateFromAge(age: string | undefined, collectedAt: Date): Date {
  const match = age ? /(\d+)\s*([^\s.]+)/.exec(age) : null;
  if (!match) return collectedAt;
  const unit = UNIT_DAYS.find(([re]) => re.test(match[2] ?? ''));
  const days = Number(match[1]) * (unit?.[1] ?? 0);
  return new Date(collectedAt.getTime() - days * 86_400_000);
}
