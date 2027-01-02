import { z } from 'zod';

const schema = z.object({
  status: z.enum(['draft', 'published', 'archived']).optional().catch(undefined),
  failed: z.literal('1').optional().catch(undefined),
  collection: z.uuid().optional().catch(undefined),
  outside: z.literal('1').optional().catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});

/** Какой список открыт в «Материалах»: всё берётся из адреса. */
export type LessonQuery = z.infer<typeof schema>;

export const parseLessonQuery = (params: Record<string, unknown>): LessonQuery =>
  schema.parse(params);

/** Адрес того же списка; пустое и первую страницу не пишем. */
export function lessonQueryString(query: Partial<LessonQuery>): string {
  const params = new URLSearchParams();
  for (const key of ['status', 'collection', 'outside', 'failed', 'q'] as const) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  if (query.page && query.page > 1) params.set('page', String(query.page));
  return params.toString();
}

/** Список, из которого открыли урок (?from=…): чужие параметры отбрасываются. */
export const queryFrom = (from: unknown): LessonQuery =>
  parseLessonQuery(
    typeof from === 'string' ? Object.fromEntries(new URLSearchParams(from.slice(0, 1000))) : {},
  );

/** Адрес урока с памятью о списке. */
export const lessonHref = (id: string, list: string): string =>
  `/studio/l/${id}${list ? `?from=${encodeURIComponent(list)}` : ''}`;
