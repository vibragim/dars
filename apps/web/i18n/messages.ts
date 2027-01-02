import { BASE_LOCALE, type Locale } from '@it/shared';
import ar from '../messages/ar.json';
import ce from '../messages/ce.json';
import ru from '../messages/ru.json';

export type Messages = typeof ru;
type Tree = { [key: string]: string | Tree };

/**
 * Значения по умолчанию из файлов. Арабский — все тексты слушателя (за этим
 * следит тест), чеченский — только отдельные строки; недостающее берётся из русского. Правки из конструктора
 * (таблица ui_strings, ключи вида "auth.loginTitle") накладываются сверху.
 */
const BY_LOCALE: Record<Locale, Tree> = { ru, ce, ar };

function deepMerge(base: Tree, over: Tree): Tree {
  const out: Tree = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] =
      typeof value === 'object' && typeof current === 'object' ? deepMerge(current, value) : value;
  }
  return out;
}

function setPath(tree: Tree, path: string, value: string): void {
  const parts = path.split('.');
  let node = tree;
  for (const part of parts.slice(0, -1)) {
    const next = node[part];
    if (typeof next !== 'object') return; // неизвестный ключ — игнорируем
    node = next;
  }
  const last = parts.at(-1);
  if (last && typeof node[last] === 'string') node[last] = value;
}

export function buildMessages(
  locale: Locale,
  overrides: ReadonlyArray<{ key: string; value: Partial<Record<Locale, string>> }> = [],
): Messages {
  // Глубокая копия: импортированные JSON — общие для всех запросов, их нельзя менять.
  const tree = structuredClone(
    locale === BASE_LOCALE ? ru : deepMerge(ru, BY_LOCALE[locale]),
  ) as Tree;
  for (const { key, value } of overrides) {
    const text = value[locale];
    if (text) setPath(tree, key, text);
  }
  return tree as Messages;
}

/**
 * По правилам какого языка считать «1 урок, 2 урока, 5 уроков». Чеченского
 * перевода строк с числами пока нет, показывается русский текст, а чеченские
 * правила дали бы «5 урока». Появится перевод — убрать отсюда.
 */
export const formatLocale = (locale: Locale): Locale => (locale === 'ce' ? 'ru' : locale);

/**
 * Кабинет не переведён: его тексты русские на любом языке сайта, поэтому числа и
 * даты в нём тоже по-русски, иначе арабские правила дают «7 голоса».
 */
export const CABINET_LOCALE = BASE_LOCALE;

/** Разделы словаря для слушателя. Тексты кабинета (studio, cabinet) добавляет его layout. */
const PUBLIC = [
  'app',
  'home',
  'lectures',
  'questions',
  'polls',
  'quizzes',
  'auth',
  'me',
  'search',
  'news',
  'notify',
] as const;

export function publicMessages(messages: Partial<Messages>): Partial<Messages> {
  return Object.fromEntries(PUBLIC.map((k) => [k, messages[k]])) as Partial<Messages>;
}
