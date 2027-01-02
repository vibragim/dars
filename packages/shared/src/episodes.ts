/**
 * Номер серии в названии ролика и порядок серий.
 *
 * Регулярные выражения здесь только свои: образец номера, который вводит
 * лектор, превращается в поиск текста, а не в регулярное выражение. Поэтому
 * никакое название и никакой образец не могут «подвесить» обработчик.
 */

/** Цифры: обычные и арабские (٠–٩, ۰–۹) — в арабских названиях пишут и так. */
const DIGIT = '[0-9\u0660-\u0669\u06F0-\u06F9]';
const DIGITS_RUN = new RegExp(`${DIGIT}+`, 'gu');

function toNumber(digits: string): number {
  let n = 0;
  for (const ch of digits) {
    const code = ch.codePointAt(0)!;
    const value = code >= 0x6f0 ? code - 0x6f0 : code >= 0x660 ? code - 0x660 : code - 0x30; // ۰ / ٠ / 0
    n = n * 10 + value;
  }
  return n;
}

const KEYWORDS = [
  'урок',
  'серия',
  'часть',
  'лекция',
  'выпуск',
  'занятие',
  'дарс',
  'дакъа',
  'lesson',
  'part',
  'episode',
  'الدرس',
  'درس',
  'الحلقة',
  'حلقة',
  'الجزء',
  'جزء',
  'المجلس',
  'مجلس',
].join('|');

/**
 * Правила по умолчанию, по порядку. Номер без слова рядом — не больше трёх
 * цифр: «1445-й год», «#2024» и даты вроде «10.12.2024» номером не считаются.
 */
const DEFAULT_RULES: RegExp[] = [
  // «Урок 12», «Часть 3: …», «Серия №7», «الدرس ١٢»
  new RegExp(`(?<!\\p{L})(?:${KEYWORDS})\\s*(?:№\\s*)?[-.:]?\\s*(${DIGIT}{1,4})(?!${DIGIT})`, 'iu'),
  // «№12», «#12»
  new RegExp(`[№#]\\s*(${DIGIT}{1,3})(?!${DIGIT})`, 'u'),
  // «12) …», «12. …», «12 - …» в начале названия
  new RegExp(`^\\s*(${DIGIT}{1,3})\\s*(?:\\)|[.:\\-–—](?!\\s*${DIGIT}))`, 'u'),
  // «12-й урок», «3-я часть», «3-ий урок», «1-ра дакъа»
  new RegExp(
    `(?<!${DIGIT})(${DIGIT}{1,3})\\s*-?\\s*(?:й|ий|ый|ой|ая|я|ое|е|ра|урок|серия|часть|занятие|дакъа)(?!\\p{L})`,
    'iu',
  ),
];

// дефис первым в классе символов — сам по себе, а не диапазон
const DASHES = '-\u2010\u2011\u2012\u2013\u2014\u2015';
const SEPARATOR = new RegExp(`[${DASHES}\\s]`, 'u');
const NOT_SEPARATOR = new RegExp(`[^${DASHES}\\s]`, 'u');
/**
 * Промежуток из пробелов и дефисов в любом сочетании и количестве (или без него).
 * Один класс символов между буквами образца — поиск остаётся линейным.
 */
const GAP = `[${DASHES}\\s]*`;
const SPECIAL = /[\\^$.*+?()[\]{}|/]/g;

/** Кусок образца → поиск этого текста: пробелы и дефисы — как угодно, буквы — без учёта регистра. */
function literal(text: string): string {
  let out = '';
  let gap = false;
  for (const ch of text) {
    if (SEPARATOR.test(ch)) {
      gap = true;
    } else {
      if (gap) out += GAP;
      gap = false;
      out += ch.replace(SPECIAL, '\\$&');
    }
  }
  return gap ? out + GAP : out;
}

const compiled = new Map<string, RegExp | null>();

/**
 * Свой образец номера: кусок названия с номером любой серии — «Урок 1»,
 * «1-ра дакъа», «(1)». Число становится «любым номером», остальное ищется как
 * текст. null — образец не подходит: нет числа, чисел несколько, нет текста
 * рядом с числом или он длиннее 60 символов.
 */
export function numberTemplate(sample: string): RegExp | null {
  const text = sample.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (compiled.has(text)) return compiled.get(text)!;
  let result: RegExp | null = null;
  const runs = text.match(DIGITS_RUN) ?? [];
  if (text.length >= 2 && text.length <= 60 && runs.length === 1 && runs[0]!.length <= 4) {
    const at = text.search(DIGITS_RUN);
    const before = text.slice(0, at).trimEnd();
    const after = text.slice(at + runs[0]!.length).trimStart();
    // рядом с числом нужен текст, а не одни пробелы и дефисы: иначе подошло бы любое число
    if (NOT_SEPARATOR.test(before + after)) {
      const left = literal(before);
      const right = literal(after);
      // между текстом и номером пробел или дефис не обязателен: «№1» найдёт и «№ 1»
      const joinLeft = left && !left.endsWith(GAP) ? GAP : '';
      const joinRight = right && !right.startsWith(GAP) ? GAP : '';
      const start = /^\p{L}/u.test(before) ? '(?<!\\p{L})' : '';
      const end = /\p{L}$/u.test(after) ? '(?!\\p{L})' : '';
      result = new RegExp(
        `${start}${left}${joinLeft}(?<!${DIGIT})(${DIGIT}{1,4})(?!${DIGIT})${joinRight}${right}${end}`,
        'iu',
      );
    }
  }
  if (compiled.size > 500) compiled.clear();
  compiled.set(text, result);
  return result;
}

/**
 * Номер серии из названия: «Урок 12», «12) …», «№12», «12-й урок», «Часть 3».
 * С образцом (см. numberTemplate) ищется только он.
 */
export function episodeNumber(title: string, template?: string | null): number | null {
  const text = title.normalize('NFC');
  let match: RegExpExecArray | null = null;
  if (template) {
    match = numberTemplate(template)?.exec(text) ?? null;
  } else {
    for (const rule of DEFAULT_RULES) {
      match = rule.exec(text);
      if (match) break;
    }
  }
  return match ? toNumber(match[1]!) : null;
}

/**
 * Порядок просмотра: от первой серии к последней. Часть плейлистов YouTube
 * идёт «новые сверху»; если номера в названиях в основном убывают, список
 * переворачивается. Без номеров порядок не меняется (судить не по чему).
 */
export function readingOrder<T extends { title: string }>(videos: readonly T[]): T[] {
  const numbers = videos.map((v) => episodeNumber(v.title)).filter((n): n is number => n !== null);
  let up = 0;
  let down = 0;
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i]! > numbers[i - 1]!) up += 1;
    else if (numbers[i]! < numbers[i - 1]!) down += 1;
  }
  return down > up ? [...videos].reverse() : [...videos];
}
