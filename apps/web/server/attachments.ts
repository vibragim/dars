import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { cleanTitle, cutText, pickText, type LocalizedText } from '@it/shared';
import { audit } from './audit';
import { isAllowed } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { mainLocale } from './main-locale';
import type { ObjectStorage } from './storage';

const { attachments, mediaAssets, contentItems, collections } = schema;

/**
 * Материалы урока и плейлиста: PDF и Word (ADR 0013).
 *
 * Файл на странице слушателя — публикация. Поэтому:
 * - файл, добавленный преподавателем, подтверждён сразу; файл редактора или
 *   администратора ждёт подтверждения преподавателя и до тех пор слушателю не виден;
 * - подтверждённый файл переименовывает и удаляет только преподаватель
 *   (переименование подтверждает его заново; правило продублировано триггером БД);
 * - порядок — не содержание: его меняет вся команда.
 *
 * Права (content.edit, content.publish) проверяет вызывающий код; здесь —
 * правила для подтверждённых файлов и целостность. Неподтверждённый файл — как
 * черновик урока: удалить его может преподаватель или автор с правом
 * content.trash_own_draft (редактор; у администратора этого права нет).
 */

type Fail<E extends string> = { ok: false; error: E };

export type AttachmentOwner = { lessonId: string } | { collectionId: string };
export type AttachmentActor = {
  userId: string;
  /** content.publish — преподаватель. */
  canPublish: boolean;
  /** content.trash_own_draft — удалить свой неподтверждённый файл. */
  canTrashOwnDraft: boolean;
};
export type AttachmentKind = 'pdf' | 'document';

/** Кто действует с материалами: права из матрицы (packages/shared/src/permissions.ts). */
export const attachmentActor = (user: SessionUser): AttachmentActor => ({
  userId: user.userId,
  canPublish: isAllowed(user, 'content.publish'),
  canTrashOwnDraft: isAllowed(user, 'content.trash_own_draft'),
});

/**
 * Почему нельзя переименовать или удалить материал (null — можно). Одни и те же
 * правила у сервиса и у кнопок кабинета: кнопку, которую сервер отклонит, не показываем.
 */
export function renameDenied(
  actor: AttachmentActor,
  row: { verified: boolean },
): 'publish_needs_teacher' | null {
  return row.verified && !actor.canPublish ? 'publish_needs_teacher' : null;
}
export function removeDenied(
  actor: AttachmentActor,
  row: { verified: boolean; createdBy: string | null },
): 'publish_needs_teacher' | 'forbidden' | null {
  if (actor.canPublish) return null;
  if (row.verified) return 'publish_needs_teacher';
  // неподтверждённый файл — как черновик: только свой и с правом content.trash_own_draft
  return actor.canTrashOwnDraft && row.createdBy === actor.userId ? null : 'forbidden';
}

export const MAX_ATTACHMENTS = 20;
const TITLE_MAX = 200;

export type StudioAttachment = {
  id: string;
  title: LocalizedText;
  kind: AttachmentKind;
  sizeBytes: number;
  position: number;
  verified: boolean;
  /** Версия для «Подтвердить»: меняется при каждой правке содержимого (не порядка). */
  updatedAt: Date;
  createdBy: string | null;
};

const ownerColumn = (owner: AttachmentOwner) =>
  'lessonId' in owner
    ? eq(attachments.contentItemId, owner.lessonId)
    : eq(attachments.collectionId, owner.collectionId);

const order = [asc(attachments.position), asc(attachments.createdAt), asc(attachments.id)] as const;

/** Название по умолчанию: имя файла без расширения. */
function titleFromName(name: string | null): string {
  return (name ?? '')
    .trim()
    .replace(/\.[a-z0-9]{1,8}$/i, '')
    .trim();
}

/** Новое время подтверждения строго позже прошлого (как у урока, ADR 0011). */
const reverified = (at: Date) =>
  sql`greatest(${at.toISOString()}::timestamptz, ${attachments.verifiedAt} + interval '1 millisecond')`;

export function createAttachments(
  db: Database,
  storage: ObjectStorage | null,
  options: { now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());

  type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
  async function locked(tx: Tx, id: string) {
    const [row] = await tx.select().from(attachments).where(eq(attachments.id, id)).for('update');
    return row ?? null;
  }

  /**
   * Урок или плейлист под блокировкой. Добавление и перестановки в одном списке
   * берут её первой и идут по очереди: без неё две перестановки блокировали
   * строки списка в разном порядке и Postgres прерывал одну из них (deadlock).
   * NO KEY UPDATE, а не UPDATE: записи, которые только ссылаются на урок (место
   * прослушивания, закладки), берут его строку на проверку внешнего ключа и
   * ждать конца добавления не должны.
   */
  async function lockOwner(tx: Tx, owner: AttachmentOwner, opts: { live: boolean }) {
    const [found] =
      'lessonId' in owner
        ? await tx
            .select({ id: contentItems.id })
            .from(contentItems)
            .where(
              and(
                eq(contentItems.id, owner.lessonId),
                opts.live ? isNull(contentItems.deletedAt) : undefined,
              ),
            )
            .for('no key update')
        : await tx
            .select({ id: collections.id })
            .from(collections)
            .where(
              and(
                eq(collections.id, owner.collectionId),
                opts.live ? isNull(collections.deletedAt) : undefined,
              ),
            )
            .for('no key update');
    return found !== undefined;
  }

  return {
    /** Все материалы для кабинета, с неподтверждёнными. */
    async forStudio(owner: AttachmentOwner): Promise<StudioAttachment[]> {
      const rows = await db
        .select({
          id: attachments.id,
          title: attachments.title,
          kind: mediaAssets.kind,
          sizeBytes: mediaAssets.sizeBytes,
          position: attachments.position,
          verifiedAt: attachments.verifiedAt,
          updatedAt: attachments.updatedAt,
          createdBy: attachments.createdBy,
        })
        .from(attachments)
        .innerJoin(mediaAssets, eq(mediaAssets.id, attachments.mediaAssetId))
        .where(ownerColumn(owner))
        .orderBy(...order);
      return rows.map(({ verifiedAt, kind, ...r }) => ({
        ...r,
        kind: kind as AttachmentKind,
        verified: verifiedAt !== null,
      }));
    },

    async add(
      actor: AttachmentActor,
      owner: AttachmentOwner,
      input: { assetId: string; title?: string | undefined },
    ): Promise<
      | { ok: true; id: string; title: string }
      | Fail<'not_found' | 'media_not_found' | 'media_in_use' | 'too_many' | 'title_required'>
    > {
      const locale = await mainLocale(db);
      return db.transaction(async (tx) => {
        // владелец под блокировкой: два файла не встанут на одно место
        if (!(await lockOwner(tx, owner, { live: true }))) {
          return { ok: false, error: 'not_found' } as const;
        }

        const [media] = await tx
          .select({ id: mediaAssets.id, name: mediaAssets.originalName })
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.id, input.assetId),
              eq(mediaAssets.createdBy, actor.userId),
              inArray(mediaAssets.kind, ['pdf', 'document']),
              eq(mediaAssets.status, 'ready'),
            ),
          )
          .for('update');
        if (!media) return { ok: false, error: 'media_not_found' } as const;
        const [used] = await tx
          .select({
            id: attachments.id,
            lessonId: attachments.contentItemId,
            collectionId: attachments.collectionId,
            createdBy: attachments.createdBy,
            title: attachments.title,
          })
          .from(attachments)
          .where(eq(attachments.mediaAssetId, media.id));
        if (used) {
          // тот же запрос ещё раз (ответ потерялся при обрыве связи): файл уже здесь,
          // под тем названием, с которым его добавили, даже если его потом поправили
          const here =
            'lessonId' in owner
              ? used.lessonId === owner.lessonId
              : used.collectionId === owner.collectionId;
          return here && used.createdBy === actor.userId
            ? ({ ok: true, id: used.id, title: pickText(used.title, locale) } as const)
            : ({ ok: false, error: 'media_in_use' } as const);
        }

        const [stats] = await tx
          .select({
            count: sql<number>`count(*)::int`,
            last: sql<number>`coalesce(max(${attachments.position}), 0)::int`,
          })
          .from(attachments)
          .where(ownerColumn(owner));
        if ((stats?.count ?? 0) >= MAX_ATTACHMENTS)
          return { ok: false, error: 'too_many' } as const;

        const title = (
          cleanTitle(input.title ?? '', TITLE_MAX) || cutText(titleFromName(media.name), TITLE_MAX)
        ).trim();
        if (!title) return { ok: false, error: 'title_required' } as const;
        const at = now();
        const [row] = await tx
          .insert(attachments)
          .values({
            ...('lessonId' in owner
              ? { contentItemId: owner.lessonId }
              : { collectionId: owner.collectionId }),
            mediaAssetId: media.id,
            title: { [locale]: title } as LocalizedText,
            position: (stats?.last ?? 0) + 1,
            ...(actor.canPublish ? { verifiedBy: actor.userId, verifiedAt: at } : {}),
            createdBy: actor.userId,
            createdAt: at,
            updatedAt: at,
          })
          .returning({ id: attachments.id });
        await audit(tx, {
          actorId: actor.userId,
          action: 'attachment.add',
          entity: 'attachment',
          entityId: row!.id,
          // название в том же виде, что у переименования и удаления: { язык: текст }
          after: { owner, title: { [locale]: title }, verified: actor.canPublish },
        });
        return { ok: true, id: row!.id, title } as const;
      });
    },

    async rename(
      actor: AttachmentActor,
      id: string,
      input: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'title_required' | 'publish_needs_teacher'>> {
      const title = cleanTitle(input, TITLE_MAX).trim();
      if (!title) return { ok: false, error: 'title_required' };
      const locale = await mainLocale(db);
      return db.transaction(async (tx) => {
        const row = await locked(tx, id);
        if (!row) return { ok: false, error: 'not_found' } as const;
        const verified = row.verifiedAt !== null;
        const denied = renameDenied(actor, { verified });
        if (denied) return { ok: false, error: denied } as const;
        if (row.title[locale] === title) return { ok: true } as const;
        const at = now();
        await tx
          .update(attachments)
          .set({
            title: { ...row.title, [locale]: title },
            updatedAt: at,
            ...(verified ? { verifiedBy: actor.userId, verifiedAt: reverified(at) } : {}),
          })
          .where(eq(attachments.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'attachment.rename',
          entity: 'attachment',
          entityId: id,
          before: { title: row.title },
          after: { title: { ...row.title, [locale]: title } },
        });
        return { ok: true } as const;
      });
    },

    /** На одно место выше или ниже. Места перенумеровываются подряд с 1. */
    async move(id: string, direction: 'up' | 'down'): Promise<{ ok: true } | Fail<'not_found'>> {
      return db.transaction(async (tx) => {
        const [peek] = await tx
          .select({ lessonId: attachments.contentItemId, collectionId: attachments.collectionId })
          .from(attachments)
          .where(eq(attachments.id, id));
        if (!peek) return { ok: false, error: 'not_found' } as const;
        const owner: AttachmentOwner = peek.lessonId
          ? { lessonId: peek.lessonId }
          : { collectionId: peek.collectionId! };
        await lockOwner(tx, owner, { live: false });
        const siblings = await tx
          .select({ id: attachments.id, position: attachments.position })
          .from(attachments)
          .where(ownerColumn(owner))
          .orderBy(...order)
          .for('update');
        const ids = siblings.map((s) => s.id);
        const from = ids.indexOf(id);
        // файл удалили, пока ждали очереди
        if (from < 0) return { ok: false, error: 'not_found' } as const;
        const to = direction === 'up' ? from - 1 : from + 1;
        if (to >= 0 && to < ids.length) [ids[from], ids[to]] = [ids[to]!, ids[from]!];
        for (const [index, sid] of ids.entries()) {
          const current = siblings.find((s) => s.id === sid)!.position;
          if (current !== index + 1) {
            await tx
              .update(attachments)
              // порядок — не правка содержимого: updated_at (версия для «Подтвердить») не трогаем
              .set({ position: index + 1, updatedAt: sql`${attachments.updatedAt}` })
              .where(eq(attachments.id, sid));
          }
        }
        return { ok: true } as const;
      });
    },

    async remove(
      actor: AttachmentActor,
      id: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'publish_needs_teacher' | 'forbidden'>> {
      const removed = await db.transaction(async (tx) => {
        const row = await locked(tx, id);
        if (!row) return { ok: false, error: 'not_found' } as const;
        const denied = removeDenied(actor, {
          verified: row.verifiedAt !== null,
          createdBy: row.createdBy,
        });
        if (denied) return { ok: false, error: denied } as const;
        const [media] = await tx
          .select({
            key: mediaAssets.storageKey,
            kind: mediaAssets.kind,
            size: mediaAssets.sizeBytes,
          })
          .from(mediaAssets)
          .where(eq(mediaAssets.id, row.mediaAssetId));
        await tx.delete(attachments).where(eq(attachments.id, id));
        await tx.delete(mediaAssets).where(eq(mediaAssets.id, row.mediaAssetId));
        await audit(tx, {
          actorId: actor.userId,
          action: 'attachment.remove',
          entity: 'attachment',
          entityId: id,
          before: {
            title: row.title,
            kind: media?.kind,
            sizeBytes: media?.size,
            verified: row.verifiedAt !== null,
          },
        });
        return { ok: true, key: media?.key ?? null } as const;
      });
      if (!removed.ok) return removed;
      // файл — после записи в БД: при сбое останется лишний файл, а не ссылка в пустоту
      if (removed.key && storage) {
        const key = removed.key;
        await storage.delete(key).catch((error: unknown) => {
          // ключ — без названия и имени файла; по нему лишний файл удалят вручную
          console.error(`[materials] файл ${key} не удалён из хранилища: ${(error as Error).name}`);
        });
      }
      return { ok: true };
    },

    /**
     * Подтвердить файл помощника (только преподаватель — проверяет и вызывающий код,
     * и триггер). seen — версия (updatedAt), которую преподаватель видел: если файл
     * успели переименовать, подтверждать нечего — 'changed', пусть посмотрит заново.
     */
    async verify(
      teacherId: string,
      id: string,
      seen: Date,
    ): Promise<{ ok: true } | Fail<'not_found' | 'changed'>> {
      return db.transaction(async (tx) => {
        const row = await locked(tx, id);
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.verifiedAt !== null) return { ok: true } as const;
        if (row.updatedAt.getTime() !== seen.getTime()) {
          return { ok: false, error: 'changed' } as const;
        }
        await tx
          .update(attachments)
          .set({ verifiedBy: teacherId, verifiedAt: now() })
          .where(eq(attachments.id, id));
        await audit(tx, {
          actorId: teacherId,
          action: 'attachment.verify',
          entity: 'attachment',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },
  };
}

export type Attachments = ReturnType<typeof createAttachments>;
