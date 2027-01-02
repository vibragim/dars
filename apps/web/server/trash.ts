import { and, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { LocalizedText } from '@it/shared';
import { audit } from './audit';
import { deleteCover } from './cover-file';
import type { ObjectStorage } from './storage';
import { lockVideo, videosOnSite } from './video-usage';
import { parseVideoLink, refKey, type VideoRef } from './video-links';

const { attachments, collections, contentItems, importRules, mediaAssets } = schema;

/**
 * Корзина: удалённое лежит 30 дней, потом исчезает насовсем. Преподаватель
 * удаляет и возвращает всё; редактор — только свои черновики (матрица прав:
 * content.trash и content.trash_own_draft). Права проверяет вызывающий код и
 * передаёт сюда как scope.
 */
export const TRASH_DAYS = 30;
const DAY = 86_400_000;
/** Удалённое раньше этого времени из корзины уже не вернуть. */
export const trashEdge = (now: Date) => new Date(now.getTime() - TRASH_DAYS * DAY);

export type TrashActor = { userId: string; scope: 'all' | 'own_drafts' };
export type TrashKind = 'lesson' | 'playlist';
export type TrashRow = {
  kind: TrashKind;
  id: string;
  title: LocalizedText;
  deletedAt: Date;
  /** Сколько полных или неполных дней осталось до удаления насовсем. */
  daysLeft: number;
};
type Result = { ok: true } | { ok: false; error: 'not_found' | 'forbidden' };
type RestoreResult =
  | Result
  /** Пока урок лежал в корзине, его ролик поставили в другой урок. */
  | { ok: false; error: 'video_in_use'; lesson: { id: string; title: LocalizedText } };

export function createTrash(
  db: Database,
  storage: ObjectStorage | null,
  now: () => Date = () => new Date(),
) {
  const erase = async (key: string) => {
    await storage?.delete(key).catch((error: unknown) => {
      console.error(`[trash] файл ${key} не удалён: ${(error as Error).name}`);
    });
  };
  const edge = () => trashEdge(now());

  return {
    /**
     * Удалить урок. Опубликованный сразу пропадает у слушателей; подпись
     * преподавателя снимается, поэтому из корзины он возвращается скрытым.
     */
    async trashLesson(actor: TrashActor, id: string): Promise<Result> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: contentItems.status, createdBy: contentItems.createdBy })
          .from(contentItems)
          .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (
          actor.scope === 'own_drafts' &&
          (row.status !== 'draft' || row.createdBy !== actor.userId)
        ) {
          return { ok: false, error: 'forbidden' } as const;
        }
        await tx
          .update(contentItems)
          .set({
            deletedAt: now(),
            ...(row.status === 'published'
              ? { status: 'archived' as const, verifiedBy: null, verifiedAt: null }
              : {}),
          })
          .where(eq(contentItems.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'content.trash',
          entity: 'content_item',
          entityId: id,
          before: { status: row.status },
        });
        return { ok: true } as const;
      });
    },

    /**
     * Удалить плейлист. Уроки остаются на сайте. Связанные плейлисты YouTube
     * выключаются: иначе синхронизация писала бы в удалённое.
     */
    async trashPlaylist(teacherId: string, id: string): Promise<Result> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .update(collections)
          .set({ deletedAt: now() })
          .where(and(eq(collections.id, id), isNull(collections.deletedAt)))
          .returning({ id: collections.id });
        if (rows.length === 0) return { ok: false, error: 'not_found' } as const;
        const rules = await tx
          .update(importRules)
          .set({ enabled: false })
          .where(and(eq(importRules.targetCollectionId, id), eq(importRules.enabled, true)))
          .returning({ id: importRules.id });
        await audit(tx, {
          actorId: teacherId,
          action: 'collection.trash',
          entity: 'collection',
          entityId: id,
          after: { disabledRules: rules.map((r) => r.id) },
        });
        return { ok: true } as const;
      });
    },

    async list(actor: TrashActor): Promise<TrashRow[]> {
      const at = now().getTime();
      const alive = gt(contentItems.deletedAt, edge());
      const lessons = await db
        .select({ id: contentItems.id, title: contentItems.title, at: contentItems.deletedAt })
        .from(contentItems)
        .where(
          actor.scope === 'all'
            ? alive
            : and(
                alive,
                eq(contentItems.createdBy, actor.userId),
                eq(contentItems.status, 'draft'),
              ),
        )
        .orderBy(desc(contentItems.deletedAt))
        .limit(500);
      const lists =
        actor.scope === 'all'
          ? await db
              .select({ id: collections.id, title: collections.title, at: collections.deletedAt })
              .from(collections)
              .where(gt(collections.deletedAt, edge()))
              .orderBy(desc(collections.deletedAt))
              .limit(500)
          : [];
      return [
        ...lessons.map((r) => ({ ...r, kind: 'lesson' as const })),
        ...lists.map((r) => ({ ...r, kind: 'playlist' as const })),
      ]
        .map(({ at: deletedAt, ...r }) => ({
          ...r,
          deletedAt: deletedAt!,
          daysLeft: Math.ceil((deletedAt!.getTime() + TRASH_DAYS * DAY - at) / DAY),
        }))
        .sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());
    },

    /** Вернуть из корзины. Урок возвращается скрытым или черновиком, плейлист — каким был. */
    async restore(actor: TrashActor, kind: TrashKind, id: string): Promise<RestoreResult> {
      return db.transaction(async (tx): Promise<RestoreResult> => {
        if (kind === 'playlist') {
          if (actor.scope !== 'all') return { ok: false, error: 'forbidden' } as const;
          const rows = await tx
            .update(collections)
            .set({ deletedAt: null })
            .where(and(eq(collections.id, id), gt(collections.deletedAt, edge())))
            .returning({ id: collections.id });
          if (rows.length === 0) return { ok: false, error: 'not_found' } as const;
        } else {
          const own =
            actor.scope === 'all'
              ? undefined
              : and(eq(contentItems.createdBy, actor.userId), eq(contentItems.status, 'draft'));
          const mine = and(eq(contentItems.id, id), gt(contentItems.deletedAt, edge()), own);
          const [row] = await tx
            .select({ url: contentItems.externalUrl, player: contentItems.embedUrl })
            .from(contentItems)
            .where(mine);
          if (!row) return { ok: false, error: 'not_found' } as const;
          // один ролик — один урок: пока этот лежал в корзине, его ролик могли занять
          const refs = new Map<string, VideoRef>();
          for (const link of [row.url, row.player]) {
            const parsed = link ? parseVideoLink(link) : null;
            if (parsed?.ok) refs.set(refKey(parsed.ref), parsed.ref);
          }
          for (const key of [...refs.keys()].sort()) await lockVideo(tx, refs.get(key)!);
          const [used] = (
            await videosOnSite(tx, [...refs.values()], { exceptLesson: id, activeOnly: true })
          ).values();
          if (used) {
            const lesson = { id: used.id, title: used.title };
            return { ok: false, error: 'video_in_use', lesson } as const;
          }
          const rows = await tx
            .update(contentItems)
            .set({ deletedAt: null })
            .where(mine)
            .returning({ id: contentItems.id });
          if (rows.length === 0) return { ok: false, error: 'not_found' } as const;
        }
        await audit(tx, {
          actorId: actor.userId,
          action: kind === 'lesson' ? 'content.restore' : 'collection.restore',
          entity: kind === 'lesson' ? 'content_item' : 'collection',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },

    /**
     * Убрать насовсем то, что пролежало 30 дней (раз в час, обработчик файлов).
     * Урок из импорта оставляет пустую запись: по ней синхронизация YouTube
     * помнит, что ролик удалили, и не возвращает его. Материалы (PDF, Word),
     * оставшиеся без урока, уберёт cleanupStale.
     */
    async purge(): Promise<number> {
      const old = lte(contentItems.deletedAt, edge());
      const lessons = await db
        .select({
          id: contentItems.id,
          imported: sql<boolean>`(${contentItems.source} <> 'upload' AND ${contentItems.externalId} IS NOT NULL)`,
          assetId: contentItems.mediaAssetId,
        })
        .from(contentItems)
        .where(
          and(
            old,
            // у записи импорта после первой очистки убирать уже нечего
            or(
              eq(contentItems.source, 'upload'),
              isNull(contentItems.externalId),
              sql`${contentItems.mediaAssetId} IS NOT NULL`,
              sql`${contentItems.coverAssetId} IS NOT NULL`,
              sql`EXISTS (SELECT 1 FROM ${attachments} WHERE ${attachments.contentItemId} = ${contentItems.id})`,
            ),
          ),
        )
        .limit(200);
      let removed = 0;
      for (const l of lessons) {
        const files = await db.transaction(async (tx) => {
          // пока выбирали, урок могли вернуть
          const [row] = await tx
            .select({ coverAssetId: contentItems.coverAssetId })
            .from(contentItems)
            .where(and(eq(contentItems.id, l.id), old))
            .for('update');
          if (!row) return null;
          if (l.imported) {
            await tx.delete(attachments).where(eq(attachments.contentItemId, l.id));
          } else {
            await tx.delete(contentItems).where(eq(contentItems.id, l.id));
          }
          const cover = await deleteCover(tx, row.coverAssetId);
          if (!l.assetId) return [cover];
          const [asset] = await tx
            .delete(mediaAssets)
            .where(eq(mediaAssets.id, l.assetId))
            .returning({ key: mediaAssets.storageKey, playback: mediaAssets.playbackKey });
          return asset ? [cover, asset.key, asset.playback] : [cover];
        });
        if (!files) continue;
        removed += 1;
        // файлы — после записи в БД: при сбое останется лишний файл, а не ссылка в пустоту
        for (const key of files) if (key) await erase(key);
      }
      const lists = await db
        .delete(collections)
        .where(lte(collections.deletedAt, edge()))
        .returning({ id: collections.id, coverAssetId: collections.coverAssetId });
      for (const { coverAssetId } of lists) {
        const cover = await deleteCover(db, coverAssetId);
        if (cover) await erase(cover);
      }
      return removed + lists.length;
    },
  };
}

export type Trash = ReturnType<typeof createTrash>;
