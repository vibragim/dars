/**
 * Одиночные половинки пар UTF-16 заменяются на U+FFFD (как String.prototype.toWellFormed),
 * а символ U+0000 убирается. Такое бывает во входных данных; Postgres не принимает
 * половинки в jsonb, а U+0000 — ни в jsonb, ни в text.
 */
export function wellFormed(text: string): string {
  return text
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
    .replaceAll('\u0000', '');
}

/**
 * В тексте есть хоть один видимый знак. Пробелы нулевой ширины, метки направления,
 * пустые знаки хангыля и Брайля trim() не убирает, и такое название было бы пустым местом.
 */
export function hasVisible(text: string): boolean {
  return /[^\s\p{Cc}\p{Cf}\p{Cs}\p{Mn}\p{Me}\u115F\u1160\u3164\uFFA0\u2800]/u.test(text);
}

/** Название: края обрезаны, не длиннее max; без видимых знаков — пустая строка. */
export function cleanTitle(text: string, max: number): string {
  return hasVisible(text) ? cutText(text.trim(), max) : '';
}

/**
 * Обрезать текст до max символов (кодовых точек), не разрывая эмодзи и другие
 * символы из двух половинок UTF-16. Обычный slice() режет посередине, и название
 * с эмодзи на границе не сохраняется в базу.
 */
export function cutText(text: string, max: number): string {
  const clean = wellFormed(text);
  // быстрый путь: короче max даже в половинках UTF-16
  if (clean.length <= max) return clean;
  return Array.from(clean).slice(0, max).join('');
}

/**
 * Многострочный текст от человека (вопрос, ответ): переводы строк — \n,
 * управляющие символы и знаки, переворачивающие направление текста, убраны
 * (метки RLM/LRM и ZWJ/ZWNJ для арабского и эмодзи остаются), пробелы в конце
 * строк убраны, больше одной пустой строки подряд не бывает, края обрезаны.
 * Текст из одних невидимых знаков — пустой.
 * Сайт и форма считают длину одинаково: textLength(cleanMultiline(text)).
 */
export function cleanMultiline(text: string): string {
  if (!hasVisible(text)) return '';
  return (
    wellFormed(text)
      .normalize('NFC')
      .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
      // управляющие C0/C1 (кроме \t и \n), BOM, невидимый пробел и переворот направления
      .replace(
        /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\uFEFF\u200B\u202A-\u202E\u2066-\u2069]/g,
        '',
      )
      .replace(/[^\S\n]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/**
 * Однострочный текст от человека (вариант ответа, название): то же, что
 * cleanMultiline, но переводы строк и табуляция становятся пробелом, а пробелы
 * подряд — одним.
 */
export function cleanLine(text: string): string {
  return cleanMultiline(text).replace(/\s+/g, ' ');
}

/** Длина в символах (кодовых точках), как считает Postgres char_length. */
export function textLength(text: string): number {
  // половинки пар UTF-16 считаются за один символ, как и в Postgres
  return text.length - (text.match(/[\ud800-\udbff][\udc00-\udfff]/g)?.length ?? 0);
}
