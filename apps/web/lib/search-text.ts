/**
 * Текст для поиска в уже полученном списке — по тем же правилам, что search_normalize
 * в базе: регистр, ё/е и чеченская палочка (Ӏ, I, l, 1) рядом с кириллицей не важны.
 */
export const searchText = (value: string): string =>
  value
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(?<=[а-я])[ӏi1l|]|[ӏi1l|](?=[а-я])/g, 'ӏ')
    .replace(/\s+/g, ' ')
    .trim();

/** Есть ли в тексте все слова запроса, в любом порядке. */
export function matchesSearch(text: string, query: string): boolean {
  const plain = searchText(text);
  return searchText(query)
    .split(' ')
    .every((word) => plain.includes(word));
}
