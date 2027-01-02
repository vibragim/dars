import { pathOf } from './nav-pending';

type History = {
  currentEntry: { index: number } | null;
  entries(): ReadonlyArray<{ url: string | null }>;
};

/**
 * Предыдущая страница в истории вкладки — та самая, куда ведёт ссылка (номер
 * страницы списка не важен). Где браузер историю не показывает — false: тогда
 * срабатывает обычная ссылка.
 */
export function cameFrom(
  href: string,
  history = (globalThis as { navigation?: History }).navigation,
): boolean {
  const index = history?.currentEntry?.index;
  if (!history || !index || index < 1) return false;
  const url = history.entries()[index - 1]?.url;
  return url ? new URL(url).pathname === new URL(pathOf(href), url).pathname : false;
}
