import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { cleanTitle, cutText, type LocalizedText } from '@it/shared';
import { audit } from './audit';
import { deleteCover, dropCoverFile, insertCover, isCover, storeCover } from './cover-file';
import { CYCLE_KINDS } from './library';
import { mainLocale } from './main-locale';
import type { ObjectStorage } from './storage';

const { collections, collectionExclusions, collectionItems, contentItems } = schema;

/**
 * Страница плейлиста в кабинете: название, описание, обложка, состав и порядок.
 * Название, описание и обложку плейлиста, который видят слушатели, меняет
 * только преподаватель — как и у урока. Состав и порядок — вся команда:
 * сами уроки от этого не публикуются.
 */
type Fail<E extends string> = { ok: false; error: E };
type Actor = { userId: string; canPublish: boolean };

const TITLE_MAX = 300;
const DESCRIPTION_MAX = 5000;
export const MAX_PLAYLIST_ITEMS = 2000;

export type PlaylistItem = {
  id: string;
  title: LocalizedText;
  status: (typeof contentItems.$inferSelect)['status'];
};

export function createPlaylistEditor(db: Database, storage: ObjectStorage | null) {
  const cycle = (id: string) =>
    and(
      eq(collections.id, id),
      inArray(collections.kind, CYCLE_KINDS),
      isNull(collections.deletedAt),
    );
  type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
  const lock = async (tx: Tx, id: string) => {
    const [row] = await tx.select().from(collections).where(cycle(id)).for('update');
    return row ?? null;
  };
  /** Уроки по порядку вместе с удалёнными: у тех место сохраняется до возврата из корзины. */
  const members = (w: Pick<Database, 'select'>, id: string) =>
    w
      .select({
        id: contentItems.id,
        title: contentItems.title,
        status: contentItems.status,
        deletedAt: contentItems.deletedAt,
      })
      .from(collectionItems)
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(eq(collectionItems.collectionId, id))
      .orderBy(collectionItems.position, contentItems.publishedAt, contentItems.slug);

  return {
    async details(id: string): Promise<{
      description: LocalizedText | null;
      coverAssetId: string | null;
      items: PlaylistItem[];
    } | null> {
      const [row] = await db
        .select({ description: collections.description, coverAssetId: collections.coverAssetId })
        .from(collections)
        .where(cycle(id));
      if (!row) return null;
      const items = (await members(db, id))
        .filter((m) => m.deletedAt === null)
        .map(({ id: itemId, title, status }) => ({ id: itemId, title, status }));
      return { ...row, items };
    },

    /** Название и описание; base — что было в форме, чтобы не затереть чужую правку. */
    async update(
      actor: Actor,
      id: string,
      patch: {
        title: string;
        description: string;
        base: { title: string; description: string };
      },
    ): Promise<
      | { ok: true }
      | Fail<'not_found' | 'title_required' | 'publish_needs_teacher'>
      | { ok: false; error: 'changed_elsewhere'; current: { title: string; description: string } }
    > {
      const title = cleanTitle(patch.title, TITLE_MAX);
      const description = cutText(patch.description.trim(), DESCRIPTION_MAX);
      if (!title) return { ok: false, error: 'title_required' };
      const locale = await mainLocale(db);
      return db.transaction(async (tx) => {
        const row = await lock(tx, id);
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published' && !actor.canPublish) {
          return { ok: false, error: 'publish_needs_teacher' } as const;
        }
        const saved = {
          title: (row.title[locale] ?? '').trim(),
          description: (row.description?.[locale] ?? '').trim(),
        };
        const next = { title, description };
        for (const field of ['title', 'description'] as const) {
          const base = patch.base[field].trim();
          if (next[field] === base) next[field] = saved[field];
          else if (saved[field] !== base && saved[field] !== next[field]) {
            return { ok: false, error: 'changed_elsewhere', current: saved } as const;
          }
        }
        if (next.title === saved.title && next.description === saved.description) {
          return { ok: true } as const;
        }
        const text: LocalizedText = { ...row.description };
        if (next.description) text[locale] = next.description;
        else delete text[locale];
        await tx
          .update(collections)
          .set({
            title: { ...row.title, [locale]: next.title || saved.title } as LocalizedText,
            description: Object.keys(text).length > 0 ? text : null,
          })
          .where(eq(collections.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'collection.edit',
          entity: 'collection',
          entityId: id,
          before: { title: row.title, description: row.description },
          after: next,
        });
        return { ok: true } as const;
      });
    },

    /** Добавить готовые уроки в конец. Уже лежащие в плейлисте пропускаются. */
    async addItems(
      actorId: string,
      id: string,
      lessonIds: string[],
    ): Promise<{ ok: true; added: number } | Fail<'not_found' | 'too_many'>> {
      return db.transaction(async (tx) => {
        if (!(await lock(tx, id))) return { ok: false, error: 'not_found' } as const;
        const have = await members(tx, id);
        const known = new Set(have.map((m) => m.id));
        const found = new Set(
          (
            await tx
              .select({ id: contentItems.id })
              .from(contentItems)
              .where(and(inArray(contentItems.id, lessonIds), isNull(contentItems.deletedAt)))
          ).map((r) => r.id),
        );
        // порядок — как выбрал человек, а не как ответила база
        const fresh = [...new Set(lessonIds)].filter((l) => found.has(l) && !known.has(l));
        if (have.length + fresh.length > MAX_PLAYLIST_ITEMS) {
          return { ok: false, error: 'too_many' } as const;
        }
        if (fresh.length === 0) return { ok: true, added: 0 } as const;
        const [end] = await tx
          .select({ n: sql<number>`coalesce(max(${collectionItems.position}), -1)::int` })
          .from(collectionItems)
          .where(eq(collectionItems.collectionId, id));
        await tx.insert(collectionItems).values(
          fresh.map((contentItemId, i) => ({
            collectionId: id,
            contentItemId,
            position: end!.n + 1 + i,
          })),
        );
        await audit(tx, {
          actorId,
          action: 'collection.add_items',
          entity: 'collection',
          entityId: id,
          after: { lessons: fresh },
        });
        return { ok: true, added: fresh.length } as const;
      });
    },

    /** Убрать урок из плейлиста. Сам урок остаётся на сайте. */
    async removeItem(
      actorId: string,
      id: string,
      lessonId: string,
    ): Promise<{ ok: true; position: number } | Fail<'not_found'>> {
      return db.transaction(async (tx) => {
        if (!(await lock(tx, id))) return { ok: false, error: 'not_found' } as const;
        const gone = await tx
          .delete(collectionItems)
          .where(
            and(eq(collectionItems.collectionId, id), eq(collectionItems.contentItemId, lessonId)),
          )
          .returning({ position: collectionItems.position });
        if (gone.length === 0) return { ok: false, error: 'not_found' } as const;
        // синхронизация с YouTube не вернёт его обратно
        await tx
          .insert(collectionExclusions)
          .values({ collectionId: id, contentItemId: lessonId })
          .onConflictDoNothing();
        await audit(tx, {
          actorId,
          action: 'collection.remove_item',
          entity: 'collection',
          entityId: id,
          before: { lesson: lessonId, position: gone[0]!.position },
        });
        return { ok: true, position: gone[0]!.position } as const;
      });
    },

    /**
     * Вернуть урок, который только что убрали, на прежнее место (position из
     * removeItem). Исключение для синхронизации снимает триггер вставки.
     */
    async restoreItem(
      actorId: string,
      id: string,
      lessonId: string,
      position: number,
    ): Promise<{ ok: true } | Fail<'not_found' | 'too_many'>> {
      return db.transaction(async (tx) => {
        if (!(await lock(tx, id))) return { ok: false, error: 'not_found' } as const;
        const have = await members(tx, id);
        if (have.some((m) => m.id === lessonId)) return { ok: true } as const;
        if (have.length >= MAX_PLAYLIST_ITEMS) return { ok: false, error: 'too_many' } as const;
        const [lesson] = await tx
          .select({ id: contentItems.id })
          .from(contentItems)
          .where(and(eq(contentItems.id, lessonId), isNull(contentItems.deletedAt)));
        if (!lesson) return { ok: false, error: 'not_found' } as const;
        // место успели занять (новый порядок, синхронизация) — остальные сдвигаются
        const [taken] = await tx
          .select({ id: collectionItems.contentItemId })
          .from(collectionItems)
          .where(and(eq(collectionItems.collectionId, id), eq(collectionItems.position, position)))
          .limit(1);
        if (taken) {
          await tx
            .update(collectionItems)
            .set({ position: sql`${collectionItems.position} + 1` })
            .where(
              and(eq(collectionItems.collectionId, id), gte(collectionItems.position, position)),
            );
        }
        await tx
          .insert(collectionItems)
          .values({ collectionId: id, contentItemId: lessonId, position });
        await audit(tx, {
          actorId,
          action: 'collection.restore_item',
          entity: 'collection',
          entityId: id,
          after: { lesson: lessonId, position },
        });
        return { ok: true } as const;
      });
    },

    /**
     * Новый порядок целиком. Если за это время уроки добавили или убрали
     * (например, синхронизация) или переставили, порядок не пишется: человек
     * видел другой список. base — порядок, который был у него на экране.
     */
    async reorder(
      actorId: string,
      id: string,
      order: string[],
      base: string[],
    ): Promise<{ ok: true } | Fail<'not_found' | 'changed'>> {
      return db.transaction(async (tx) => {
        if (!(await lock(tx, id))) return { ok: false, error: 'not_found' } as const;
        const have = await members(tx, id);
        const visible = have.filter((m) => m.deletedAt === null).map((m) => m.id);
        const wanted = new Set(order);
        if (
          wanted.size !== order.length ||
          order.length !== visible.length ||
          !visible.every((v) => wanted.has(v)) ||
          base.length !== visible.length ||
          !visible.every((v, i) => base[i] === v)
        ) {
          return { ok: false, error: 'changed' } as const;
        }
        // удалённые остаются на своих местах, видимые занимают остальные по новому порядку
        const queue = [...order];
        const next = have.map((m) => (m.deletedAt === null ? queue.shift()! : m.id));
        await tx.execute(sql`
          UPDATE ${collectionItems} SET position = o.n - 1
          FROM unnest(${sql.param(next)}::uuid[]) WITH ORDINALITY AS o(id, n)
          WHERE ${collectionItems.collectionId} = ${id} AND ${collectionItems.contentItemId} = o.id`);
        await audit(tx, {
          actorId,
          action: 'collection.reorder',
          entity: 'collection',
          entityId: id,
          before: { order: visible },
          after: { order },
        });
        return { ok: true } as const;
      });
    },

    /** Обложка 960×540, которую подготовил браузер; null — убрать свою обложку. */
    async setCover(
      actor: Actor,
      id: string,
      bytes: Uint8Array | null,
    ): Promise<
      | { ok: true; coverAssetId: string | null }
      | Fail<'not_found' | 'bad_cover' | 'publish_needs_teacher' | 'storage_not_configured'>
    > {
      if (bytes && !isCover(bytes)) return { ok: false, error: 'bad_cover' };
      if (!storage) return { ok: false, error: 'storage_not_configured' };
      const [current] = await db
        .select({ status: collections.status })
        .from(collections)
        .where(cycle(id));
      if (!current) return { ok: false, error: 'not_found' };
      if (current.status === 'published' && !actor.canPublish) {
        return { ok: false, error: 'publish_needs_teacher' };
      }
      const cover = bytes ? await storeCover(storage, bytes) : null;
      const assetId = cover?.id ?? null;
      const done = await db.transaction(async (tx) => {
        const row = await lock(tx, id);
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published' && !actor.canPublish) {
          return { ok: false, error: 'publish_needs_teacher' } as const;
        }
        if (cover) await insertCover(tx, cover, actor.userId);
        await tx.update(collections).set({ coverAssetId: assetId }).where(eq(collections.id, id));
        const old = await deleteCover(tx, row.coverAssetId);
        await audit(tx, {
          actorId: actor.userId,
          action: 'collection.cover',
          entity: 'collection',
          entityId: id,
          after: { coverAssetId: assetId },
        });
        return { ok: true, old } as const;
      });
      // лишний файл: прежняя обложка или новая, если плейлист успели удалить
      await dropCoverFile(storage, done.ok ? done.old : (cover?.key ?? null));
      return done.ok ? { ok: true, coverAssetId: assetId } : done;
    },
  };
}

export type PlaylistEditor = ReturnType<typeof createPlaylistEditor>;
