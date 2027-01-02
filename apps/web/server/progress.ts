import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { LocalizedText } from '@it/shared';
import { resumeFrom, type ResumeCard } from './library';

const { playbackPositions, bookmarks, contentItems, sections, collections, collectionItems } =
  schema;

/**
 * Позиция просмотра и «моменты». Вызывающий код уже проверил право
 * (progress.sync / bookmark.manage) — здесь только данные своего пользователя.
 */

export type ProgressEntry = {
  slug: string;
  positionSec: number;
  durationSec?: number | null | undefined;
  completed?: boolean | undefined;
  /** Время события на устройстве; при конфликте побеждает более позднее. */
  clientUpdatedAt: Date;
};

export type Progress = {
  positionSec: number;
  durationSec: number | null;
  completed: boolean;
  /** Когда устройство записало эту позицию (мс): плеер сравнит с записью на устройстве. */
  at: number;
};

/** Досмотрено: явный сигнал конца или осталось меньше 30 с / 5 %. */
export function isCompleted(e: {
  positionSec: number;
  durationSec?: number | null | undefined;
  completed?: boolean | undefined;
}): boolean {
  if (e.completed) return true;
  const d = e.durationSec;
  return !!d && d > 0 && (d - e.positionSec <= 30 || e.positionSec / d >= 0.95);
}

const MAX_SEC = 24 * 3600;
/**
 * Сколько последних записей смотреть для «Продолжить». Дослушанные уроки старше
 * этого окна не известны: после повторного прослушивания старого урока следующим
 * может оказаться уже дослушанный — не страшно.
 */
const HISTORY = 200;
const BOOKMARKS_PER_USER = 1000;

const visible = and(
  eq(contentItems.status, 'published'),
  isNull(contentItems.deletedAt),
  sql`(${contentItems.sectionId} IS NULL OR EXISTS (SELECT 1 FROM ${sections} WHERE ${sections.id} = ${contentItems.sectionId} AND ${sections.visible}))`,
);

export function createProgress(db: Database, now: () => Date = () => new Date()) {
  async function idsBySlug(slugs: string[]): Promise<Map<string, string>> {
    if (slugs.length === 0) return new Map();
    const rows = await db
      .select({ id: contentItems.id, slug: contentItems.slug })
      .from(contentItems)
      .where(and(inArray(contentItems.slug, slugs), visible));
    return new Map(rows.map((r) => [r.slug, r.id]));
  }

  return {
    /**
     * Сохранить пачку позиций (одна с текущего урока или все с устройства после входа).
     * Неизвестные и скрытые уроки пропускаются молча. Время устройства из будущего
     * обрезается до «сейчас», чтобы неверные часы не заблокировали запись навсегда.
     */
    async save(userId: string, entries: ProgressEntry[]): Promise<number> {
      const serverNow = now();
      // Один урок в пачке — одна строка: самое позднее событие, «досмотрено» от любого.
      const latest = new Map<string, ProgressEntry & { done: boolean }>();
      for (const e of entries) {
        const at = e.clientUpdatedAt > serverNow ? serverNow : e.clientUpdatedAt;
        const done = isCompleted(e);
        const prev = latest.get(e.slug);
        if (!prev || prev.clientUpdatedAt < at) {
          latest.set(e.slug, { ...e, clientUpdatedAt: at, done: done || !!prev?.done });
        } else if (done) prev.done = true;
      }
      const ids = await idsBySlug([...latest.keys()]);
      const rows = [...latest.values()].flatMap((e) => {
        const contentItemId = ids.get(e.slug);
        if (!contentItemId) return [];
        return [
          {
            userId,
            contentItemId,
            positionSec: Math.min(Math.max(0, Math.floor(e.positionSec)), MAX_SEC),
            durationSec:
              e.durationSec && e.durationSec > 0
                ? Math.min(Math.floor(e.durationSec), MAX_SEC)
                : null,
            completedAt: e.done ? serverNow : null,
            clientUpdatedAt: e.clientUpdatedAt,
          },
        ];
      });
      if (rows.length === 0) return 0;
      // строки — всегда в одном порядке: иначе две записи одновременно (две вкладки)
      // ждут друг друга, и базе приходится одну из них оборвать
      rows.sort((a, b) => (a.contentItemId < b.contentItemId ? -1 : 1));
      const old = playbackPositions;
      const newer = sql`${old.clientUpdatedAt} < excluded.client_updated_at`;
      const result = await db
        .insert(playbackPositions)
        .values(rows)
        .onConflictDoUpdate({
          target: [old.userId, old.contentItemId],
          set: {
            // позицию двигает только более позднее событие (часы устройства уже обрезаны)
            positionSec: sql`CASE WHEN ${newer} THEN excluded.position_sec ELSE ${old.positionSec} END`,
            durationSec: sql`CASE WHEN ${newer} THEN coalesce(excluded.duration_sec, ${old.durationSec}) ELSE coalesce(${old.durationSec}, excluded.duration_sec) END`,
            // «досмотрено» принимается от любого события, даже пришедшего с опозданием
            completedAt: sql`coalesce(${old.completedAt}, excluded.completed_at)`,
            clientUpdatedAt: sql`greatest(${old.clientUpdatedAt}, excluded.client_updated_at)`,
            updatedAt: serverNow,
          },
        })
        .returning({ userId: playbackPositions.userId });
      return result.length;
    },

    async forSlugs(userId: string, slugs: string[]): Promise<Map<string, Progress>> {
      if (slugs.length === 0) return new Map();
      const rows = await db
        .select({
          slug: contentItems.slug,
          positionSec: playbackPositions.positionSec,
          durationSec: playbackPositions.durationSec,
          completedAt: playbackPositions.completedAt,
          clientUpdatedAt: playbackPositions.clientUpdatedAt,
        })
        .from(playbackPositions)
        .innerJoin(contentItems, eq(contentItems.id, playbackPositions.contentItemId))
        .where(and(eq(playbackPositions.userId, userId), inArray(contentItems.slug, slugs)));
      return new Map(
        rows.map((r) => [
          r.slug,
          {
            positionSec: r.positionSec,
            durationSec: r.durationSec,
            completed: r.completedAt !== null,
            at: r.clientUpdatedAt.getTime(),
          },
        ]),
      );
    },

    /** Сколько видимых уроков каждого плейлиста человек уже просмотрел (адрес → число). */
    async doneByCollection(userId: string, slugs: string[]): Promise<Map<string, number>> {
      if (slugs.length === 0) return new Map();
      const rows = await db
        .select({ slug: collections.slug, done: sql<number>`count(*)::int` })
        .from(playbackPositions)
        .innerJoin(contentItems, eq(contentItems.id, playbackPositions.contentItemId))
        .innerJoin(collectionItems, eq(collectionItems.contentItemId, contentItems.id))
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .where(
          and(
            eq(playbackPositions.userId, userId),
            isNotNull(playbackPositions.completedAt),
            inArray(collections.slug, slugs),
            visible,
          ),
        )
        .groupBy(collections.slug);
      return new Map(rows.map((r) => [r.slug, r.done]));
    },

    /**
     * «Продолжить»: в каждом цикле — где остановился (недослушанный урок или
     * следующий за дослушанным), вне циклов — недослушанные уроки (см. resumeFrom).
     * Shorts не продолжаем и в окно истории не берём.
     */
    async continueWatching(userId: string, limit: number): Promise<ResumeCard[]> {
      const rows = await db
        .select({
          slug: contentItems.slug,
          positionSec: playbackPositions.positionSec,
          durationSec: playbackPositions.durationSec,
          completedAt: playbackPositions.completedAt,
        })
        .from(playbackPositions)
        .innerJoin(contentItems, eq(contentItems.id, playbackPositions.contentItemId))
        .where(
          and(
            eq(playbackPositions.userId, userId),
            or(isNotNull(playbackPositions.completedAt), gte(playbackPositions.positionSec, 10)),
            ne(contentItems.type, 'short'),
            visible,
          ),
        )
        .orderBy(desc(playbackPositions.clientUpdatedAt), asc(contentItems.slug))
        .limit(HISTORY);
      return resumeFrom(
        db,
        rows.map((r) => ({
          slug: r.slug,
          completed: r.completedAt !== null,
          positionSec: r.positionSec,
          durationSec: r.durationSec,
        })),
        limit,
      );
    },

    async addBookmark(
      userId: string,
      input: { slug: string; positionSec: number; note?: string | undefined },
    ): Promise<{ id: string } | { error: 'not_found' | 'limit' }> {
      const id = (await idsBySlug([input.slug])).get(input.slug);
      if (!id) return { error: 'not_found' };
      // Счёт и вставка под блокировкой пользователя: лимит строгий и при параллельных запросах.
      return db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'bookmarks:' + userId}))`);
        const positionSec = Math.min(Math.max(0, Math.floor(input.positionSec)), MAX_SEC);
        const note = input.note?.trim().slice(0, 280) || null;
        // то же нажатие ещё раз (дважды коснулись, повтор после обрыва): второй момент не нужен
        const [same] = await tx
          .select({ id: bookmarks.id })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.userId, userId),
              eq(bookmarks.contentItemId, id),
              sql`abs(${bookmarks.positionSec} - ${positionSec}) <= 1`,
              sql`${bookmarks.note} IS NOT DISTINCT FROM ${note}`,
              sql`${bookmarks.createdAt} > now() - interval '5 seconds'`,
            ),
          )
          .limit(1);
        if (same) return same;
        const [total] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(bookmarks)
          .where(eq(bookmarks.userId, userId));
        if ((total?.n ?? 0) >= BOOKMARKS_PER_USER) return { error: 'limit' as const };
        const [row] = await tx
          .insert(bookmarks)
          .values({
            userId,
            contentItemId: id,
            positionSec,
            note,
          })
          .returning({ id: bookmarks.id });
        return { id: row!.id };
      });
    },

    async listBookmarks(userId: string): Promise<
      Array<{
        id: string;
        slug: string;
        title: LocalizedText;
        positionSec: number;
        note: string | null;
        createdAt: Date;
      }>
    > {
      return db
        .select({
          id: bookmarks.id,
          slug: contentItems.slug,
          title: contentItems.title,
          positionSec: bookmarks.positionSec,
          note: bookmarks.note,
          createdAt: bookmarks.createdAt,
        })
        .from(bookmarks)
        .innerJoin(contentItems, eq(contentItems.id, bookmarks.contentItemId))
        .where(and(eq(bookmarks.userId, userId), visible))
        .orderBy(desc(bookmarks.createdAt))
        .limit(BOOKMARKS_PER_USER);
    },

    /** Удалить свой момент. Чужой id молча не трогается (тот же ответ, что и для несуществующего). */
    async removeBookmark(userId: string, id: string): Promise<boolean> {
      const rows = await db
        .delete(bookmarks)
        .where(and(eq(bookmarks.id, id), eq(bookmarks.userId, userId)))
        .returning({ id: bookmarks.id });
      return rows.length > 0;
    },

    /** Снять «Просмотрено»: урок снова не начат. Чужой или неизвестный урок — без ошибки. */
    async forget(userId: string, slug: string): Promise<void> {
      await db
        .delete(playbackPositions)
        .where(
          and(
            eq(playbackPositions.userId, userId),
            inArray(
              playbackPositions.contentItemId,
              db
                .select({ id: contentItems.id })
                .from(contentItems)
                .where(eq(contentItems.slug, slug)),
            ),
          ),
        );
    },

    /** Удалить всю историю просмотра пользователя (по его просьбе). */
    async clear(userId: string): Promise<void> {
      await db.delete(playbackPositions).where(eq(playbackPositions.userId, userId));
    },
  };
}

export type ProgressService = ReturnType<typeof createProgress>;
