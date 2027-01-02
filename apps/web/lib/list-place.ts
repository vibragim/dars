/** Отметка урока: дослушан ли, где остановились и когда (мс). */
export type PlaceMark = { completed: boolean; positionSec: number; at: number };
export type ListPlace<T> = {
  done: number;
  total: number;
  /** Куда ведёт кнопка; null — просмотрено всё. */
  target: { item: T; number: number; started: boolean } | null;
};

/**
 * Где человек остановился в плейлисте — для кнопки «Продолжить» на его странице.
 * Правило то же, что у «Продолжить» на Главной (resumeFrom): от свежей записи к
 * старой, недослушанный урок — он сам, дослушанный — следующий недослушанный.
 * Если записи никуда не ведут (послушал только последний урок), — первый
 * недослушанный. Shorts в счёт не идут.
 */
export function listPlace<T extends { slug: string; number: number }>(
  lessons: readonly T[],
  markOf: (slug: string) => PlaceMark | null | undefined,
): ListPlace<T> {
  const marks = lessons.map((l) => markOf(l.slug) ?? null);
  const isDone = (i: number) => marks[i]?.completed === true;
  const done = lessons.filter((_, i) => isDone(i)).length;
  const at = (i: number): ListPlace<T>['target'] => {
    const item = lessons[i];
    return item ? { item, number: item.number, started: (marks[i]?.positionSec ?? 0) >= 10 } : null;
  };
  const firstLeft = (from: number) => lessons.findIndex((_, i) => i >= from && !isDone(i));
  const recent = marks
    .flatMap((m, i) => (m && (m.completed || m.positionSec >= 10) ? [{ i, at: m.at }] : []))
    .sort((a, b) => b.at - a.at);
  for (const { i } of recent) {
    const next = isDone(i) ? firstLeft(i + 1) : i;
    if (next >= 0) return { done, total: lessons.length, target: at(next) };
  }
  return { done, total: lessons.length, target: at(firstLeft(0)) };
}
