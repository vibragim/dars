import { and, eq, isNull, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { audit } from './audit';
import { deleteCover, dropCoverFile, insertCover, isCover, storeCover } from './cover-file';
import { lessonVersion, versionColumns } from './lesson-version';
import type { ObjectStorage } from './storage';

const { contentItems } = schema;
type Fail<E extends string> = { ok: false; error: E };

/**
 * Своя обложка урока вместо картинки с площадки; bytes = null — убрать свою.
 * Черновик меняет команда, опубликованный урок — только преподаватель, и правка
 * подтверждается заново, как и правка текста (ADR 0011).
 * seen — версия на экране; в ответе — новая версия или null, если урок успели
 * изменить: тогда его сначала надо посмотреть (ADR 0025).
 */
export function createLessonCover(
  db: Database,
  storage: ObjectStorage | null,
  now = () => new Date(),
) {
  const alive = (id: string) => and(eq(contentItems.id, id), isNull(contentItems.deletedAt));
  return {
    async set(
      actor: { userId: string; canPublish: boolean },
      id: string,
      bytes: Uint8Array | null,
      seen?: string,
    ): Promise<
      | { ok: true; coverAssetId: string | null; seen: string | null }
      | Fail<'not_found' | 'bad_cover' | 'publish_needs_teacher' | 'storage_not_configured'>
    > {
      if (bytes && !isCover(bytes)) return { ok: false, error: 'bad_cover' };
      if (!storage) return { ok: false, error: 'storage_not_configured' };
      // до загрузки файла: чужому и удалённому уроку он не нужен
      const [current] = await db
        .select({ status: contentItems.status })
        .from(contentItems)
        .where(alive(id));
      if (!current) return { ok: false, error: 'not_found' };
      if (current.status === 'published' && !actor.canPublish) {
        return { ok: false, error: 'publish_needs_teacher' };
      }
      const cover = bytes ? await storeCover(storage, bytes) : null;
      const write = db.transaction(async (tx) => {
        const [row] = await tx
          .select({ ...versionColumns, status: contentItems.status })
          .from(contentItems)
          .where(alive(id))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published' && !actor.canPublish) {
          return { ok: false, error: 'publish_needs_teacher' } as const;
        }
        const coverAssetId = cover?.id ?? null;
        const version = {
          old: null as string | null,
          coverAssetId,
          seen: seen === lessonVersion(row) ? lessonVersion({ ...row, coverAssetId }) : null,
        };
        if (coverAssetId === row.coverAssetId) return { ok: true, ...version } as const;
        if (cover) await insertCover(tx, cover, actor.userId);
        await tx
          .update(contentItems)
          .set({
            coverAssetId,
            ...(row.status === 'published'
              ? {
                  verifiedBy: actor.userId,
                  verifiedAt: sql`greatest(${now().toISOString()}::timestamptz, ${contentItems.verifiedAt} + interval '1 millisecond')`,
                }
              : {}),
          })
          .where(eq(contentItems.id, id));
        const old = await deleteCover(tx, row.coverAssetId);
        await audit(tx, {
          actorId: actor.userId,
          action: 'content.cover',
          entity: 'content_item',
          entityId: id,
          after: { coverAssetId },
        });
        return { ok: true, ...version, old } as const;
      });
      let done: Awaited<typeof write>;
      try {
        done = await write;
      } catch (error) {
        await dropCoverFile(storage, cover?.key ?? null);
        throw error;
      }
      await dropCoverFile(storage, done.ok ? done.old : (cover?.key ?? null));
      return done.ok ? { ok: true, coverAssetId: done.coverAssetId, seen: done.seen } : done;
    },
  };
}

export type LessonCover = ReturnType<typeof createLessonCover>;
