import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { LocalizedText } from '@it/shared';

const { contentItems, contentStats } = schema;

/**
 * Сколько раз урок начали и дослушали. Только числа по дням: ни имён, ни
 * устройств, ни адресов — узнать, кто слушал, по этой таблице нельзя.
 */
export type StatEvent = 'start' | 'finish';
export const STATS_DAYS = 30;
const HOUR = 3_600_000;
const MAX_REMEMBERED = 20_000;

/**
 * Одно и то же событие с одного адреса — не чаще раза в час, чтобы обновление
 * страницы не накручивало числа. Помнит только память процесса, на диск адреса
 * не попадают.
 */
export function createOncePerHour(now: () => number = Date.now) {
  const seen = new Map<string, number>();
  return (key: string): boolean => {
    const at = now();
    if (at - (seen.get(key) ?? -Infinity) < HOUR) return false;
    if (seen.size >= MAX_REMEMBERED) {
      for (const [k, t] of seen) if (at - t >= HOUR) seen.delete(k);
      if (seen.size >= MAX_REMEMBERED) seen.clear();
    }
    seen.set(key, at);
    return true;
  };
}

export function createLessonStats(
  db: Database,
  options: { timeZone: () => Promise<string>; now?: () => Date },
) {
  const now = options.now ?? (() => new Date());
  /** День по часам сайта, а не сервера: вечерние уроки не уезжают на завтра. */
  const day = async (daysAgo = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: await options.timeZone() }).format(
      new Date(now().getTime() - daysAgo * 24 * HOUR),
    );
  const sum = (column: typeof contentStats.starts | typeof contentStats.finishes) =>
    sql<number>`coalesce(sum(${column}), 0)::int`;

  return {
    /** Засчитать событие у опубликованного урока; о неизвестном молчим. */
    async record(slug: string, event: StatEvent): Promise<void> {
      const [item] = await db
        .select({ id: contentItems.id })
        .from(contentItems)
        .where(
          and(
            eq(contentItems.slug, slug),
            eq(contentItems.status, 'published'),
            isNull(contentItems.deletedAt),
          ),
        );
      if (!item) return;
      const starts = event === 'start' ? 1 : 0;
      const finishes = 1 - starts;
      await db
        .insert(contentStats)
        .values({ contentItemId: item.id, day: await day(), starts, finishes })
        .onConflictDoUpdate({
          target: [contentStats.contentItemId, contentStats.day],
          set: {
            starts: sql`${contentStats.starts} + ${starts}`,
            finishes: sql`${contentStats.finishes} + ${finishes}`,
          },
        });
    },

    /** Числа одного урока за последние 30 дней. */
    async lesson(id: string): Promise<{ starts: number; finishes: number }> {
      const [row] = await db
        .select({ starts: sum(contentStats.starts), finishes: sum(contentStats.finishes) })
        .from(contentStats)
        .where(
          and(eq(contentStats.contentItemId, id), gte(contentStats.day, await day(STATS_DAYS - 1))),
        );
      return row ?? { starts: 0, finishes: 0 };
    },

    /** Что слушали чаще всего за 30 дней. */
    async top(
      limit = 50,
    ): Promise<Array<{ id: string; title: LocalizedText; starts: number; finishes: number }>> {
      const starts = sum(contentStats.starts);
      return db
        .select({
          id: contentItems.id,
          title: contentItems.title,
          starts,
          finishes: sum(contentStats.finishes),
        })
        .from(contentStats)
        .innerJoin(contentItems, eq(contentItems.id, contentStats.contentItemId))
        .where(
          and(gte(contentStats.day, await day(STATS_DAYS - 1)), isNull(contentItems.deletedAt)),
        )
        .groupBy(contentItems.id)
        .orderBy(desc(starts), contentItems.id)
        .limit(limit);
    },
  };
}

export type LessonStats = ReturnType<typeof createLessonStats>;
