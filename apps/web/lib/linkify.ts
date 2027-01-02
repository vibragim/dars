import { cleanLink } from './news-limits';

/** Кусок строки: текст или ссылка (href — проверенный адрес). */
export type TextPart = { text: string; href?: string };

const URL_START = /https:\/\/[^\s<>"«»]+/g;
/** Знаки, которыми кончается фраза, а не адрес: «…на https://t.me/x.» */
const TAIL = '.,;:!?…"\'’”]';

/** Убрать с конца адреса знаки препинания; закрывающая скобка остаётся, если её открыли в адресе. */
function trimTail(url: string): string {
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1]!;
    if (ch === ')') {
      const head = url.slice(0, end);
      if (head.split('(').length >= head.split(')').length) break;
    } else if (!TAIL.includes(ch)) break;
    end -= 1;
  }
  return url.slice(0, end);
}

/**
 * Адреса в тексте записи — ссылками (ADR 0020): только https, по тем же
 * правилам, что поле «Ссылка» (без логина и пароля, с доменом через точку).
 * Остальное — текст как есть.
 */
export function linkParts(line: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of line.matchAll(URL_START)) {
    const url = trimTail(match[0]);
    const checked = cleanLink(url);
    if (!checked.ok || checked.link === null) continue;
    const start = match.index;
    if (start > last) parts.push({ text: line.slice(last, start) });
    parts.push({ text: url, href: checked.link });
    last = start + url.length;
  }
  if (last < line.length) parts.push({ text: line.slice(last) });
  return parts;
}
