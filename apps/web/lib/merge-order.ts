/**
 * Список обновился на сервере, а здесь есть несохранённый порядок. Свой порядок
 * остаётся, данные уроков берутся новые, добавленные встают в конец.
 */
export function mergeOrder<T extends { id: string }>(
  mine: readonly T[],
  server: readonly T[],
): T[] {
  const fresh = new Map(server.map((i) => [i.id, i]));
  const kept = mine.flatMap((i) => fresh.get(i.id) ?? []);
  const have = new Set(kept.map((i) => i.id));
  return [...kept, ...server.filter((i) => !have.has(i.id))];
}
