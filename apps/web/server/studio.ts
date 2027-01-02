import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { schema, slugify, type Database } from '@it/db';
import { cleanTitle, cutText, telegramPost, type LocalizedText } from '@it/shared';
import { audit } from './audit';
import { RETRYABLE } from './media-processing';
import { lessonVersion, versionColumns } from './lesson-version';
import { AUDIO_TYPES, coverFor, CYCLE_KINDS, embedFor, ownCover, type CycleKind } from './library';

/** Из чего берётся картинка первого урока плейлиста. */
type FirstLesson = { source: string; externalId: string | null; coverAssetId: string | null };
import { mainLocale } from './main-locale';
import { pgCode } from './pg-error';
import { embedSrc, parseVideoLink, refKey, type LinkError, type VideoRef } from './video-links';
import type { MetaError, Resolved } from './video-meta';
import { lockVideo, videosOnSite } from './video-usage';

const { auditLog, contentItems, mediaAssets, collections, collectionItems, sections, importRules } =
  schema;

/**
 * Кабинет: аудиоурок из загруженного файла. Урок создаётся черновиком;
 * опубликовать его может только преподаватель и только после обработки файла
 * (оба правила продублированы триггерами в БД). Права (content.edit,
 * content.publish) проверяет вызывающий код.
 */

type Fail<E extends string> = { ok: false; error: E };

export type LessonPatch = {
  title?: string | undefined;
  description?: string | undefined;
  /** Ссылка на ролик VK или Rutube — плеер урока; null — убрать плеер. */
  player?: string | null | undefined;
  /** Ссылка на пост Telegram с аудио урока; null — убрать (ADR 0016). */
  audioLink?: string | null | undefined;
  /**
   * Что было в форме, когда её открыли. Поле, которое не трогали, не пишется;
   * если его за это время изменил кто-то другой, а мы правим то же — конфликт.
   */
  base?: { title?: string | undefined; description?: string | undefined } | undefined;
  /**
   * Версия урока на экране. С ней в ответе придёт новая версия, с которой урок
   * можно сразу показать, или null, если его успел изменить кто-то другой (ADR 0025).
   */
  seen?: string | undefined;
};
export type UpdateError =
  | 'not_found'
  | 'title_required'
  | 'publish_needs_teacher'
  | 'player_not_allowed'
  | 'bad_audio_link'
  | 'audio_not_allowed'
  /** Правка оставила бы опубликованный урок без видео и аудио. */
  | 'nothing_to_play';
/** Почему ссылка не подходит для плеера: не разобрана, не VK/Rutube или ролик недоступен. */
export type PlayerProblem = LinkError | MetaError | 'platform';

const TITLE_MAX = 300;
const DESCRIPTION_MAX = 5000;

/** Текст на одном языке в многоязычном поле; пустой текст убирает этот язык. */
function withText(
  current: LocalizedText | null,
  locale: keyof LocalizedText,
  text: string,
): LocalizedText | null {
  const next: LocalizedText = { ...current };
  if (text) next[locale] = text;
  else delete next[locale];
  return Object.keys(next).length ? next : null;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Урок из импорта (не свой файл), который не входит ни в один плейлист или серию. */
const importedOutside = and(
  ne(contentItems.source, 'upload'),
  sql`NOT EXISTS (SELECT 1 FROM ${collectionItems} WHERE ${collectionItems.contentItemId} = ${contentItems.id})`,
)!;

/** Короткий случайный хвост: адреса уроков с одинаковыми названиями не совпадут. */
function suffix(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 6);
}

/**
 * Уроку есть что проиграть: свой файл — только после обработки; без файла —
 * ролик YouTube или плеер VK/Rutube.
 */
function isPlayable(
  row: Parameters<typeof embedFor>[0] & {
    audioLink: string | null;
    media: (typeof mediaAssets.$inferSelect)['status'] | null;
  },
): boolean {
  if (row.media !== null) return row.media === 'ready';
  // без своего файла урок показывает YouTube, плеер VK или Rutube или аудио в Telegram
  return row.source === 'youtube' || embedFor(row) !== null || row.audioLink !== null;
}

/** Какие уроки показать в «Материалах». */
export type LessonFilter = {
  status?: 'draft' | 'published' | 'archived';
  collectionId?: string;
  source?: 'upload';
  /** Файл не удалось обработать. */
  failed?: boolean;
  /** Импорт (не свои файлы) вне плейлистов и серий: «Видео» и Shorts. */
  outside?: boolean;
  /** Слова из названия или описания (палочка, ё и регистр не важны). */
  query?: string;
  /** Слова ищем и в названиях плейлистов урока. */
  inTitlesOfPlaylists?: boolean;
  /** Кроме уроков этого плейлиста — для «Добавить урок». */
  notIn?: string;
};

function listConditions(filter: LessonFilter) {
  const conditions = [isNull(contentItems.deletedAt)];
  if (filter.status) conditions.push(eq(contentItems.status, filter.status));
  if (filter.source) conditions.push(eq(contentItems.source, filter.source));
  if (filter.failed) {
    conditions.push(eq(mediaAssets.status, 'failed'), ne(contentItems.status, 'archived'));
  }
  if (filter.outside) conditions.push(importedOutside);
  for (const word of (filter.query ?? '').slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 6)) {
    const like = word.replace(/[\\%_]/g, (c) => `\\${c}`); // % и _ — буквально
    const own = sql`${contentItems.searchText} LIKE '%' || search_normalize(${like}) || '%'`;
    conditions.push(
      filter.inTitlesOfPlaylists
        ? sql`(${own} OR EXISTS (SELECT 1 FROM ${collectionItems} JOIN ${collections} ON ${collections.id} = ${collectionItems.collectionId} WHERE ${collectionItems.contentItemId} = ${contentItems.id} AND ${collections.deletedAt} IS NULL AND search_normalize(localized_values(${collections.title})) LIKE '%' || search_normalize(${like}) || '%'))`
        : own,
    );
  }
  if (filter.notIn) {
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM ${collectionItems} WHERE ${collectionItems.contentItemId} = ${contentItems.id} AND ${collectionItems.collectionId} = ${filter.notIn})`,
    );
  }
  return conditions;
}

export function createStudio(
  db: Database,
  options: {
    now?: () => Date;
    /** Проверка ролика на площадке — для плеера VK/Rutube у урока. */
    resolve?: (refs: VideoRef[]) => Promise<Resolved>;
  } = {},
) {
  const now = options.now ?? (() => new Date());
  return {
    /** Аудиосерии, в которые можно добавить урок. */
    async audioSeries(): Promise<Array<{ id: string; title: LocalizedText }>> {
      return db
        .select({ id: collections.id, title: collections.title })
        .from(collections)
        .innerJoin(sections, eq(sections.id, collections.sectionId))
        .where(and(eq(sections.kind, 'audio'), isNull(collections.deletedAt)))
        .orderBy(collections.position, collections.createdAt);
    },

    async createAudioLesson(
      userId: string,
      input: { title: string; collectionId: string | null; assetId: string },
    ): Promise<
      | { ok: true; id: string; seen: string }
      | Fail<'title_required' | 'media_not_found' | 'media_in_use' | 'collection_not_found'>
    > {
      const title = cleanTitle(input.title, 300);
      if (!title) return { ok: false, error: 'title_required' };
      const locale = await mainLocale(db);
      return db.transaction(async (tx) => {
        // версия урока: с ней его показывают слушателям прямо из окна «Добавить» (ADR 0025)
        const created = async (id: string) => {
          const [row] = await tx
            .select(versionColumns)
            .from(contentItems)
            .where(eq(contentItems.id, id));
          return { ok: true, id, seen: lessonVersion(row!) } as const;
        };
        const [media] = await tx
          .select({
            id: mediaAssets.id,
            status: mediaAssets.status,
            duration: mediaAssets.durationSec,
          })
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.id, input.assetId),
              eq(mediaAssets.createdBy, userId),
              eq(mediaAssets.kind, 'audio'),
              sql`${mediaAssets.status} <> 'uploading'`,
            ),
          )
          .for('update');
        if (!media) return { ok: false, error: 'media_not_found' } as const;
        const [used] = await tx
          .select({
            id: contentItems.id,
            createdBy: contentItems.createdBy,
            status: contentItems.status,
            title: contentItems.title,
            deletedAt: contentItems.deletedAt,
          })
          .from(contentItems)
          .where(eq(contentItems.mediaAssetId, media.id));
        // Урок уже создан этим же запросом, а ответ потерялся в сети: повтор отдаёт
        // его же, а не делает второй такой же. Название берём из повтора.
        const again =
          used && used.createdBy === userId && used.status === 'draft' && !used.deletedAt;
        if (used && !again) return { ok: false, error: 'media_in_use' } as const;

        const [audioSection] = await tx
          .select({ id: sections.id })
          .from(sections)
          .where(eq(sections.kind, 'audio'))
          .limit(1);
        let collectionId: string | null = null;
        let sectionId = audioSection?.id ?? null;
        if (input.collectionId) {
          // только аудиосерии: урок не попадёт в плейлист видео
          const [col] = await tx
            .select({ id: collections.id, sectionId: collections.sectionId })
            .from(collections)
            .innerJoin(sections, eq(sections.id, collections.sectionId))
            .where(
              and(
                eq(collections.id, input.collectionId),
                eq(sections.kind, 'audio'),
                isNull(collections.deletedAt),
              ),
            );
          if (!col) return { ok: false, error: 'collection_not_found' } as const;
          collectionId = col.id;
          sectionId = col.sectionId;
        }

        if (used) {
          const lists = await tx
            .select({ id: collectionItems.collectionId })
            .from(collectionItems)
            .where(eq(collectionItems.contentItemId, used.id));
          // серия другая — это уже не повтор: пусть человек решит на странице урока
          if (lists.some((l) => l.id !== collectionId) || (collectionId && lists.length === 0)) {
            return { ok: false, error: 'media_in_use' } as const;
          }
          if (used.title[locale] !== title) {
            await tx
              .update(contentItems)
              .set({ title: { ...used.title, [locale]: title } as LocalizedText })
              .where(eq(contentItems.id, used.id));
          }
          return created(used.id);
        }

        const [item] = await tx
          .insert(contentItems)
          .values({
            type: 'lesson',
            format: 'audio',
            sectionId,
            slug: `${slugify(title)}-${suffix()}`,
            title: { [locale]: title } as LocalizedText,
            source: 'upload',
            mediaAssetId: media.id,
            durationSec: media.duration,
            createdBy: userId,
          })
          .returning({ id: contentItems.id });
        if (collectionId) {
          // в конец серии; блокировка серии — чтобы два урока не встали на одно место
          await tx.execute(sql`SELECT 1 FROM ${collections} WHERE id = ${collectionId} FOR UPDATE`);
          await tx.insert(collectionItems).values({
            collectionId,
            contentItemId: item!.id,
            position: sql`(SELECT coalesce(max(${collectionItems.position}), 0) + 1 FROM ${collectionItems} WHERE ${collectionItems.collectionId} = ${collectionId})`,
          });
        }
        await audit(tx, {
          actorId: userId,
          action: 'content.create',
          entity: 'content_item',
          entityId: item!.id,
        });
        return created(item!.id);
      });
    },

    /**
     * Другой аудиофайл для того же урока. Только пока урок не на сайте: новый
     * звук опубликованного урока — это новая публикация. oldKeys — файлы, которые
     * больше не нужны; их удаляет вызывающий код после записи в БД.
     */
    async replaceAudio(
      userId: string,
      id: string,
      assetId: string,
    ): Promise<
      | { ok: true; oldKeys: string[] }
      | Fail<'not_found' | 'media_not_found' | 'media_in_use' | 'lesson_published'>
    > {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: contentItems.status, old: contentItems.mediaAssetId })
          .from(contentItems)
          .where(
            and(
              eq(contentItems.id, id),
              eq(contentItems.source, 'upload'),
              eq(contentItems.format, 'audio'),
              isNull(contentItems.deletedAt),
            ),
          )
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published') return { ok: false, error: 'lesson_published' } as const;
        const [media] = await tx
          .select({ id: mediaAssets.id, duration: mediaAssets.durationSec })
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.id, assetId),
              eq(mediaAssets.createdBy, userId),
              eq(mediaAssets.kind, 'audio'),
              sql`${mediaAssets.status} <> 'uploading'`,
            ),
          )
          .for('update');
        if (!media) return { ok: false, error: 'media_not_found' } as const;
        const used = await tx.$count(contentItems, eq(contentItems.mediaAssetId, assetId));
        if (used > 0) return { ok: false, error: 'media_in_use' } as const;
        await tx
          .update(contentItems)
          .set({ mediaAssetId: assetId, durationSec: media.duration })
          .where(eq(contentItems.id, id));
        const [old] = row.old
          ? await tx
              .delete(mediaAssets)
              .where(eq(mediaAssets.id, row.old))
              .returning({ key: mediaAssets.storageKey, playback: mediaAssets.playbackKey })
          : [];
        await audit(tx, {
          actorId: userId,
          action: 'content.replace_file',
          entity: 'content_item',
          entityId: id,
        });
        return {
          ok: true,
          oldKeys: [old?.key, old?.playback].filter((k): k is string => Boolean(k)),
        } as const;
      });
    },

    /** Обработать тот же аудиофайл ещё раз: сбой был не в файле, а на сервере. */
    async retryAudio(
      userId: string,
      id: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'nothing_to_retry'>> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ media: contentItems.mediaAssetId })
          .from(contentItems)
          .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        const again = row.media
          ? await tx
              .update(mediaAssets)
              .set({ status: 'uploaded', attempts: 0, processingError: null, lockedUntil: null })
              .where(
                and(
                  eq(mediaAssets.id, row.media),
                  eq(mediaAssets.kind, 'audio'),
                  eq(mediaAssets.status, 'failed'),
                  inArray(mediaAssets.processingError, [...RETRYABLE]),
                ),
              )
              .returning({ id: mediaAssets.id })
          : [];
        if (again.length === 0) return { ok: false, error: 'nothing_to_retry' } as const;
        await audit(tx, {
          actorId: userId,
          action: 'content.retry_file',
          entity: 'content_item',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },

    async item(id: string) {
      const [row] = await db
        .select({
          id: contentItems.id,
          slug: contentItems.slug,
          type: contentItems.type,
          title: contentItems.title,
          description: contentItems.description,
          status: contentItems.status,
          createdBy: contentItems.createdBy,
          format: contentItems.format,
          source: contentItems.source,
          externalId: contentItems.externalId,
          externalUrl: contentItems.externalUrl,
          embedUrl: contentItems.embedUrl,
          audioLink: contentItems.audioLink,
          coverAssetId: contentItems.coverAssetId,
          mediaAssetId: contentItems.mediaAssetId,
          durationSec: contentItems.durationSec,
          media: {
            status: mediaAssets.status,
            error: mediaAssets.processingError,
            name: mediaAssets.originalName,
          },
        })
        .from(contentItems)
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)));
      return row ? { ...row, seen: lessonVersion(row) } : null;
    },

    /**
     * Уроки для кабинета. Главный список — свои файлы (source: 'upload'), чтобы
     * большой импорт из YouTube их не вытеснил. С плейлистом — его уроки по порядку
     * в плейлисте (например, черновики из синхронизации), иначе сначала новые.
     */
    async list(filter: LessonFilter = {}, limit = 200, offset = 0) {
      const conditions = listConditions(filter);
      const columns = {
        ...versionColumns,
        id: contentItems.id,
        slug: contentItems.slug,
        format: contentItems.format,
        type: contentItems.type,
        durationSec: contentItems.durationSec,
        status: contentItems.status,
        createdAt: contentItems.createdAt,
        createdBy: contentItems.createdBy,
        mediaStatus: mediaAssets.status,
        mediaError: mediaAssets.processingError,
      };
      if (filter.collectionId) {
        return db
          .select(columns)
          .from(contentItems)
          .innerJoin(
            collectionItems,
            and(
              eq(collectionItems.contentItemId, contentItems.id),
              eq(collectionItems.collectionId, filter.collectionId),
            ),
          )
          .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
          .where(and(...conditions))
          .orderBy(collectionItems.position, contentItems.createdAt, contentItems.id)
          .limit(limit)
          .offset(offset);
      }
      return db
        .select(columns)
        .from(contentItems)
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(and(...conditions))
        .orderBy(desc(contentItems.createdAt), contentItems.id)
        .limit(limit)
        .offset(offset);
    },

    /**
     * Соседи урока в том же списке — для «Предыдущий» и «Следующий». Сам урок под
     * фильтр может уже не подходить (черновик только что показали): место считаем
     * по порядку списка, а не по номеру.
     */
    async neighbours(
      id: string,
      filter: LessonFilter = {},
    ): Promise<{ previous: string | null; next: string | null }> {
      const none = { previous: null, next: null };
      const list = filter.collectionId;
      const inList = and(
        eq(collectionItems.contentItemId, contentItems.id),
        eq(collectionItems.collectionId, list ?? id),
      );
      const [at] = await db
        .select({ position: collectionItems.position })
        .from(contentItems)
        .leftJoin(collectionItems, inList)
        .where(eq(contentItems.id, id));
      if (!at || (list && at.position === null)) return none;
      const created = sql`(SELECT me.created_at FROM content_items me WHERE me.id = ${id})`;
      const side = async (next: boolean) => {
        const later = next ? sql`>` : sql`<`;
        const earlier = next ? sql`<` : sql`>`;
        const dir = next ? asc : desc;
        const back = next ? desc : asc;
        const query = db.select({ id: contentItems.id }).from(contentItems);
        const [row] = await (
          list
            ? query
                .innerJoin(collectionItems, inList)
                .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
                .where(
                  and(
                    ...listConditions(filter),
                    sql`(${collectionItems.position}, ${contentItems.createdAt}, ${contentItems.id}) ${later} (${at.position}, ${created}, ${id}::uuid)`,
                  ),
                )
                .orderBy(
                  dir(collectionItems.position),
                  dir(contentItems.createdAt),
                  dir(contentItems.id),
                )
            : query
                .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
                .where(
                  and(
                    ...listConditions(filter),
                    // сначала новые, внутри одного времени — по номеру
                    sql`(${contentItems.createdAt} ${earlier} ${created} OR (${contentItems.createdAt} = ${created} AND ${contentItems.id} ${later} ${id}::uuid))`,
                  ),
                )
                .orderBy(back(contentItems.createdAt), dir(contentItems.id))
        ).limit(1);
        return row?.id ?? null;
      };
      const [previous, next] = await Promise.all([side(false), side(true)]);
      return { previous, next };
    },

    /** Готовы ли файлы уроков — окно «Добавить» ждёт конца обработки. */
    async mediaOf(
      ids: readonly string[],
    ): Promise<Array<{ id: string; media: (typeof mediaAssets.$inferSelect)['status'] | null }>> {
      if (ids.length === 0) return [];
      return db
        .select({ id: contentItems.id, media: mediaAssets.status })
        .from(contentItems)
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(and(inArray(contentItems.id, [...ids]), isNull(contentItems.deletedAt)));
    },

    /** Сколько уроков подходит под тот же фильтр, что у list. */
    async countLessons(filter: LessonFilter = {}): Promise<number> {
      const base = db.select({ n: sql<number>`count(*)::int` }).from(contentItems);
      const inList = filter.collectionId
        ? base.innerJoin(
            collectionItems,
            and(
              eq(collectionItems.contentItemId, contentItems.id),
              eq(collectionItems.collectionId, filter.collectionId),
            ),
          )
        : base;
      const [row] = await inList
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(and(...listConditions(filter)));
      return row?.n ?? 0;
    },

    /** В каких плейлистах и сериях лежат уроки, считая черновики: урок → список. */
    async playlistsOf(
      lessonIds: readonly string[],
    ): Promise<Map<string, Array<{ id: string; title: LocalizedText }>>> {
      const found = new Map<string, Array<{ id: string; title: LocalizedText }>>();
      if (lessonIds.length === 0) return found;
      const rows = await db
        .select({
          lesson: collectionItems.contentItemId,
          id: collections.id,
          title: collections.title,
        })
        .from(collectionItems)
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .where(
          and(
            inArray(collectionItems.contentItemId, [...lessonIds]),
            inArray(collections.kind, CYCLE_KINDS),
            isNull(collections.deletedAt),
          ),
        )
        .orderBy(asc(collections.position), asc(collections.createdAt), asc(collections.id));
      for (const { lesson, ...list } of rows) {
        found.set(lesson, [...(found.get(lesson) ?? []), list]);
      }
      return found;
    },

    /** Названия разделов «Видео» и «Shorts» из базы — куда импорт кладёт уроки вне плейлистов. */
    async importSections(): Promise<{
      videos: LocalizedText | null;
      shorts: LocalizedText | null;
    }> {
      const rows = await db
        .select({ kind: sections.kind, label: sections.label })
        .from(sections)
        .where(sql`${sections.kind} IN ('videos', 'shorts')`)
        .orderBy(sections.position);
      return {
        videos: rows.find((r) => r.kind === 'videos')?.label ?? null,
        shorts: rows.find((r) => r.kind === 'shorts')?.label ?? null,
      };
    },

    /** Сколько черновиков импорта ждут публикации вне плейлистов. */
    async outsideDrafts(): Promise<number> {
      return db.$count(
        contentItems,
        and(eq(contentItems.status, 'draft'), isNull(contentItems.deletedAt), importedOutside),
      );
    },

    /**
     * Плейлисты, где ждут публикации черновики импорта (синхронизация YouTube,
     * ссылки на VK и Rutube), — со ссылкой на них в кабинете.
     */
    async draftCollections(): Promise<Array<{ id: string; title: LocalizedText; drafts: number }>> {
      return db
        .select({
          id: collections.id,
          title: collections.title,
          drafts: sql<number>`count(*)::int`,
        })
        .from(collectionItems)
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .where(
          and(
            eq(contentItems.status, 'draft'),
            ne(contentItems.source, 'upload'),
            isNull(contentItems.deletedAt),
            isNull(collections.deletedAt),
          ),
        )
        .groupBy(collections.id)
        .orderBy(collections.position, collections.id);
    },

    /**
     * Плейлисты и серии для кабинета: раздел, опубликован ли, сколько в нём
     * уроков, идёт цикл или завершён. Порядок — как во вкладке «Лекции».
     * С id — один плейлист (страница плейлиста в кабинете).
     */
    async playlists(filter: { id?: string } = {}): Promise<
      Array<{
        id: string;
        kind: CycleKind;
        slug: string;
        title: LocalizedText;
        /** Раздел «Лекций» (null — вне разделов): кабинет группирует по нему. */
        sectionId: string | null;
        section: LocalizedText | null;
        status: (typeof collections.$inferSelect)['status'];
        lessons: number;
        /** Из них видят слушатели; 0 — плейлист на сайте не показывается. */
        live: number;
        finishedAt: Date | null;
        /** Своя обложка или картинка первого урока. */
        cover: string | null;
      }>
    > {
      const rows = await db
        .select({
          id: collections.id,
          kind: collections.kind,
          slug: collections.slug,
          title: collections.title,
          sectionId: collections.sectionId,
          section: sections.label,
          status: collections.status,
          lessons: sql<number>`(SELECT count(*)::int FROM ${collectionItems} JOIN ${contentItems} ON ${contentItems.id} = ${collectionItems.contentItemId} WHERE ${collectionItems.collectionId} = ${collections.id} AND ${contentItems.deletedAt} IS NULL)`,
          live: sql<number>`(SELECT count(*)::int FROM ${collectionItems} JOIN ${contentItems} ON ${contentItems.id} = ${collectionItems.contentItemId} WHERE ${collectionItems.collectionId} = ${collections.id} AND ${contentItems.deletedAt} IS NULL AND ${contentItems.status} = 'published')`,
          finishedAt: collections.finishedAt,
          coverAssetId: collections.coverAssetId,
          firstLesson: sql<FirstLesson | null>`(SELECT json_build_object('source', ${contentItems.source}, 'externalId', ${contentItems.externalId}, 'coverAssetId', ${contentItems.coverAssetId}) FROM ${collectionItems} JOIN ${contentItems} ON ${contentItems.id} = ${collectionItems.contentItemId} WHERE ${collectionItems.collectionId} = ${collections.id} AND ${contentItems.deletedAt} IS NULL ORDER BY ${collectionItems.position} LIMIT 1)`,
        })
        .from(collections)
        .leftJoin(sections, eq(sections.id, collections.sectionId))
        .where(
          and(
            inArray(collections.kind, CYCLE_KINDS),
            isNull(collections.deletedAt),
            filter.id !== undefined ? eq(collections.id, filter.id) : undefined,
          ),
        )
        .orderBy(
          asc(sections.position),
          // разделы с одинаковым местом не перемешиваются: кабинет группирует соседние
          asc(collections.sectionId),
          asc(collections.position),
          asc(collections.createdAt),
          asc(collections.id),
        );
      return rows.map(({ coverAssetId, firstLesson, ...r }) => ({
        ...r,
        kind: r.kind as CycleKind,
        cover:
          ownCover(coverAssetId) ??
          (firstLesson && (ownCover(firstLesson.coverAssetId) ?? coverFor(firstLesson))),
      }));
    },

    /**
     * Цикл завершён или снова идёт. Завершённый не попадает в «Что нового» на
     * Главной, но остаётся в «Продолжить» у тех, кто его не досмотрел.
     * Права (content.edit) проверяет вызывающий код.
     */
    async setFinished(
      actorId: string,
      id: string,
      finished: boolean,
    ): Promise<{ ok: true } | Fail<'not_found'>> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ finishedAt: collections.finishedAt })
          .from(collections)
          .where(
            and(
              eq(collections.id, id),
              inArray(collections.kind, CYCLE_KINDS),
              isNull(collections.deletedAt),
            ),
          )
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if ((row.finishedAt !== null) === finished) return { ok: true } as const;
        const finishedAt = finished ? now() : null;
        await tx.update(collections).set({ finishedAt }).where(eq(collections.id, id));
        await audit(tx, {
          actorId,
          action: finished ? 'collection.finish' : 'collection.reopen',
          entity: 'collection',
          entityId: id,
          before: { finishedAt: row.finishedAt },
          after: { finishedAt },
        });
        return { ok: true } as const;
      });
    },

    /** Плейлист или серия — для заголовка отфильтрованного списка. */
    async collection(id: string): Promise<{ id: string; title: LocalizedText } | null> {
      const [row] = await db
        .select({ id: collections.id, title: collections.title })
        .from(collections)
        .where(and(eq(collections.id, id), isNull(collections.deletedAt)));
      return row ?? null;
    },

    /**
     * Правка урока: название и описание (на основном языке сайта), плеер VK
     * или Rutube у видео из YouTube и ссылка на аудио в Telegram. Черновик
     * правит команда (content.edit); опубликованный — только преподаватель,
     * и правка подтверждается заново (verified_by/verified_at; дублирует
     * триггер БД, ADR 0011 и 0016).
     */
    async update(
      actor: { userId: string; canPublish: boolean },
      id: string,
      patch: LessonPatch,
    ): Promise<
      | { ok: true; seen?: string | null }
      | Fail<UpdateError>
      | { ok: false; error: 'bad_player'; reason: PlayerProblem }
      | { ok: false; error: 'player_in_use'; lesson: { id: string; title: LocalizedText } }
      | { ok: false; error: 'changed_elsewhere'; current: { title: string; description: string } }
    > {
      const title = patch.title === undefined ? undefined : cleanTitle(patch.title, TITLE_MAX);
      if (title === '') return { ok: false, error: 'title_required' };
      const description =
        patch.description === undefined
          ? undefined
          : cutText(patch.description.trim(), DESCRIPTION_MAX);

      // удалённый урок ролик не держит: его можно взять плеером
      const playerUsed = async (w: Pick<Database, 'select'>, ref: VideoRef) => {
        const used = (await videosOnSite(w, [ref], { exceptLesson: id, activeOnly: true })).get(
          refKey(ref),
        );
        return used
          ? ({
              ok: false,
              error: 'player_in_use',
              lesson: { id: used.id, title: used.title },
            } as const)
          : null;
      };
      const load = async (w: Pick<Database, 'select'>, lock: boolean) => {
        const query = w
          .select({
            status: contentItems.status,
            type: contentItems.type,
            format: contentItems.format,
            source: contentItems.source,
            title: contentItems.title,
            description: contentItems.description,
            embedUrl: contentItems.embedUrl,
            audioLink: contentItems.audioLink,
            externalId: contentItems.externalId,
            mediaAssetId: contentItems.mediaAssetId,
            coverAssetId: contentItems.coverAssetId,
            media: mediaAssets.status,
          })
          .from(contentItems)
          .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
          .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)));
        const [row] = await (lock ? query.for('update', { of: contentItems }) : query);
        return row ?? null;
      };
      const current = await load(db, false);
      if (!current) return { ok: false, error: 'not_found' };
      if (current.status === 'published' && !actor.canPublish) {
        return { ok: false, error: 'publish_needs_teacher' };
      }

      // аудио в Telegram: ссылка на пост открытого канала, в одном виде (ADR 0016)
      let audioLink = current.audioLink;
      if (patch.audioLink !== undefined) {
        if (!AUDIO_TYPES.has(current.type)) return { ok: false, error: 'audio_not_allowed' };
        if (patch.audioLink === null) {
          audioLink = null;
        } else {
          const post = telegramPost(patch.audioLink);
          if (!post) return { ok: false, error: 'bad_audio_link' };
          audioLink = post.url;
        }
      }

      // плеер: сначала разбор и проверка на площадке — вне транзакции (сеть)
      let embedUrl = current.embedUrl;
      /**
       * Ролик плеера: его занятость проверяется ещё раз внутри транзакции —
       * всегда, даже если он совпал с прочитанным до неё плеером урока: тот
       * могли успеть сменить.
       */
      let playerRef: VideoRef | null = null;
      if (patch.player !== undefined) {
        // у видео из VK/Rutube плеер — сам ролик, его не меняют. У аудиоурока плеер —
        // видео той же лекции: на странице урока вкладки «Видео» и «Аудио» (ADR 0016)
        const replaces = current.source === 'youtube' && current.format === 'video';
        const joins = current.format === 'audio' && AUDIO_TYPES.has(current.type);
        if (!replaces && !joins) {
          return { ok: false, error: 'player_not_allowed' };
        }
        if (patch.player === null) {
          embedUrl = null;
        } else {
          const bad = (reason: PlayerProblem) =>
            ({ ok: false, error: 'bad_player', reason }) as const;
          const link = parseVideoLink(patch.player);
          if (!link.ok) return bad(link.error);
          if (link.ref.platform === 'youtube') return bad('platform');
          const ref = link.ref;
          const was = current.embedUrl ? parseVideoLink(current.embedUrl) : null;
          if (!was?.ok || refKey(was.ref) !== refKey(ref)) {
            const checked = options.resolve
              ? (await options.resolve([ref])).results.get(refKey(ref))
              : undefined;
            if (!checked) return bad('unavailable');
            if (!checked.ok) return bad(checked.error);
            const used = await playerUsed(db, ref);
            if (used) return used;
          }
          playerRef = ref;
          embedUrl = embedSrc(ref);
        }
      }

      const locale = await mainLocale(db);
      return db.transaction(async (tx) => {
        if (playerRef) {
          // одновременно этот ролик могли импортировать или поставить плеером другому уроку
          await lockVideo(tx, playerRef);
          const used = await playerUsed(tx, playerRef);
          if (used) return used;
        }
        const row = await load(tx, true);
        if (!row) return { ok: false, error: 'not_found' } as const;
        // урок могли опубликовать, пока проверяли плеер
        if (row.status === 'published' && !actor.canPublish) {
          return { ok: false, error: 'publish_needs_teacher' } as const;
        }
        // правка поверх чужой: пишем только то, что человек изменил сам
        const saved = {
          title: (row.title[locale] ?? '').trim(),
          description: (row.description?.[locale] ?? '').trim(),
        };
        const mine = { title, description };
        for (const field of ['title', 'description'] as const) {
          const base = patch.base?.[field]?.trim();
          if (base === undefined || mine[field] === undefined) continue;
          if (mine[field] === base) mine[field] = undefined;
          else if (saved[field] !== base && saved[field] !== mine[field]) {
            return { ok: false, error: 'changed_elsewhere', current: saved } as const;
          }
        }
        const next = {
          title:
            mine.title === undefined
              ? row.title
              : (withText(row.title, locale, mine.title) ?? row.title),
          description:
            mine.description === undefined
              ? row.description
              : withText(row.description, locale, mine.description),
          embedUrl: patch.player === undefined ? row.embedUrl : embedUrl,
          audioLink: patch.audioLink === undefined ? row.audioLink : audioLink,
        };
        const fields = [
          !sameJson(next.title, row.title) && 'title',
          !sameJson(next.description, row.description) && 'description',
          next.embedUrl !== row.embedUrl && 'player',
          next.audioLink !== row.audioLink && 'audio',
        ].filter((f): f is string => f !== false);
        const done = {
          ok: true,
          ...(patch.seen === undefined
            ? {}
            : {
                seen: patch.seen === lessonVersion(row) ? lessonVersion({ ...row, ...next }) : null,
              }),
        } as const;
        if (fields.length === 0) return done;
        // опубликованный урок не остаётся пустым, с двумя пустыми вкладками (ADR 0016):
        // сначала его скрывают или ставят другую ссылку
        if (row.status === 'published' && isPlayable(row) && !isPlayable({ ...row, ...next })) {
          return { ok: false, error: 'nothing_to_play' } as const;
        }

        const at = now();
        await tx
          .update(contentItems)
          .set({
            ...next,
            // опубликованное подтверждается заново: время строго позже прошлого
            ...(row.status === 'published'
              ? {
                  verifiedBy: actor.userId,
                  verifiedAt: sql`greatest(${at.toISOString()}::timestamptz, ${contentItems.verifiedAt} + interval '1 millisecond')`,
                }
              : {}),
          })
          .where(eq(contentItems.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'content.edit',
          entity: 'content_item',
          entityId: id,
          before: {
            title: row.title,
            description: row.description,
            embedUrl: row.embedUrl,
            audioLink: row.audioLink,
          },
          after: {
            fields,
            title: next.title,
            description: next.description,
            embedUrl: next.embedUrl,
            audioLink: next.audioLink,
          },
        });
        return done;
      });
    },

    /**
     * Свой плейлист или аудиосерия без YouTube. У преподавателя открыт сразу
     * (слушатель увидит его с первым уроком), у помощника — черновик, как и
     * плейлист из синхронизации (ADR 0010).
     */
    async createPlaylist(
      actor: { userId: string; canPublish: boolean },
      /** key — ключ формы: повтор после обрыва связи не создаст второй (ADR 0022). */
      input: { title: string; kind: CycleKind; key?: string | undefined },
    ): Promise<
      | { ok: true; id: string }
      | Fail<'title_required' | 'key_taken'>
      | { ok: false; error: 'already_saved'; id: string; same: boolean; published: boolean }
    > {
      const title = cleanTitle(input.title, TITLE_MAX);
      if (!title) return { ok: false, error: 'title_required' };
      const locale = await mainLocale(db);
      const write = db.transaction(async (tx) => {
        const [section] = await tx
          .select({ id: sections.id })
          .from(sections)
          .where(eq(sections.kind, input.kind === 'audio_series' ? 'audio' : 'playlists'))
          .limit(1);
        const [row] = await tx
          .insert(collections)
          .values({
            ...(input.key ? { id: input.key } : {}),
            kind: input.kind,
            sectionId: section?.id ?? null,
            slug: `${slugify(title)}-${suffix()}`,
            title: { [locale]: title } as LocalizedText,
            position: sql`(SELECT coalesce(max(position), -1) + 1 FROM ${collections})`,
            status: actor.canPublish ? 'published' : 'draft',
            createdAt: now(),
          })
          .returning({ id: collections.id });
        await audit(tx, {
          actorId: actor.userId,
          action: 'collection.create',
          entity: 'collection',
          entityId: row!.id,
          after: { kind: input.kind, title },
        });
        return { ok: true, id: row!.id } as const;
      });
      try {
        return await write;
      } catch (error) {
        const [saved] =
          input.key && pgCode(error) === '23505'
            ? await db.select().from(collections).where(eq(collections.id, input.key))
            : [];
        if (!saved) throw error;
        // ключ от того, кто сидел в этой вкладке раньше, или плейлист уже в корзине:
        // форма возьмёт новый ключ и создаст свой (ADR 0023, 0025)
        const [creation] = await db
          .select({ actorId: auditLog.actorId })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.entity, 'collection'),
              eq(auditLog.entityId, saved.id),
              eq(auditLog.action, 'collection.create'),
            ),
          );
        if (saved.deletedAt || creation?.actorId !== actor.userId) {
          return { ok: false, error: 'key_taken' };
        }
        return saved.kind === input.kind && saved.title[locale] === title
          ? { ok: true, id: saved.id }
          : {
              ok: false,
              error: 'already_saved',
              id: saved.id,
              same: false,
              published: saved.status === 'published',
            };
      }
    },

    /** Сколько уроков всего, на сайте и ждут показа — для «Сегодня» и вкладок списка. */
    async counts(): Promise<{ all: number; published: number; draft: number; failed: number }> {
      const [row] = await db
        .select({
          all: sql<number>`count(*)::int`,
          published: sql<number>`(count(*) FILTER (WHERE ${contentItems.status} = 'published'))::int`,
          draft: sql<number>`(count(*) FILTER (WHERE ${contentItems.status} = 'draft' AND ${mediaAssets.status} IS DISTINCT FROM 'failed'))::int`,
          failed: sql<number>`(count(*) FILTER (WHERE ${contentItems.status} <> 'archived' AND ${mediaAssets.status} = 'failed'))::int`,
        })
        .from(contentItems)
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(isNull(contentItems.deletedAt));
      return row ?? { all: 0, published: 0, draft: 0, failed: 0 };
    },

    /**
     * Скрыть урок от слушателей. Это не черновик: он не напоминает о себе в
     * «Ждёт вас». Дата выхода остаётся, поэтому после повторного показа урок не
     * станет «новым». Подпись преподавателя снимаем: пока урок скрыт, его может
     * поправить помощник, и показать его снова можно только с новой подписью.
     */
    async unpublish(
      teacherId: string,
      id: string,
      /** «Черновик» — вернуть в «Ждёт вас», «Скрыт» — убрать с глаз. */
      to: 'archived' | 'draft' = 'archived',
    ): Promise<{ ok: true } | Fail<'not_found'>> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: contentItems.status })
          .from(contentItems)
          .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === to) return { ok: true } as const;
        await tx
          .update(contentItems)
          .set({ status: to, verifiedBy: null, verifiedAt: null })
          .where(eq(contentItems.id, id));
        await audit(tx, {
          actorId: teacherId,
          action: 'content.unpublish',
          entity: 'content_item',
          entityId: id,
          before: { status: row.status },
          after: { status: to },
        });
        return { ok: true } as const;
      });
    },

    /**
     * Открыть слушателям плейлист, который создал помощник. Сам он с первым
     * уроком не открывается: так ведут себя только плейлисты синхронизации
     * (ADR 0010). Право content.publish проверяет вызывающий код.
     */
    async showPlaylist(teacherId: string, id: string): Promise<{ ok: true } | Fail<'not_found'>> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: collections.status })
          .from(collections)
          .where(
            and(
              eq(collections.id, id),
              inArray(collections.kind, CYCLE_KINDS),
              isNull(collections.deletedAt),
            ),
          )
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published') return { ok: true } as const;
        await tx.update(collections).set({ status: 'published' }).where(eq(collections.id, id));
        await audit(tx, {
          actorId: teacherId,
          action: 'collection.publish',
          entity: 'collection',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },

    /** Черновики, которые можно опубликовать прямо сейчас: есть чем показать, файл обработан. */
    async readyDrafts(): Promise<Array<{ id: string; seen: string }>> {
      const rows = await db
        .select({
          ...versionColumns,
          id: contentItems.id,
          type: contentItems.type,
          media: mediaAssets.status,
        })
        .from(contentItems)
        .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(and(eq(contentItems.status, 'draft'), isNull(contentItems.deletedAt)))
        .orderBy(contentItems.createdAt, contentItems.id);
      return rows.filter(isPlayable).map((r) => ({ id: r.id, seen: lessonVersion(r) }));
    },

    /**
     * Опубликовать (только преподаватель — проверяет и вызывающий код, и триггер БД).
     * seen — версия урока на экране: подпись преподавателя не ставится под тем,
     * чего он не видел (ADR 0025).
     */
    async publish(
      teacherId: string,
      id: string,
      seen?: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'media_not_ready' | 'changed'>> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            ...versionColumns,
            status: contentItems.status,
            type: contentItems.type,
            media: mediaAssets.status,
          })
          .from(contentItems)
          .leftJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
          .where(and(eq(contentItems.id, id), isNull(contentItems.deletedAt)))
          .for('update', { of: contentItems });
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status === 'published') return { ok: true } as const;
        if (seen !== undefined && seen !== lessonVersion(row)) {
          return { ok: false, error: 'changed' } as const;
        }
        if (!isPlayable(row)) {
          return { ok: false, error: 'media_not_ready' } as const;
        }
        const at = now();
        await tx
          .update(contentItems)
          .set({
            status: 'published',
            verifiedBy: teacherId,
            verifiedAt: at,
            // у черновика из YouTube уже стоит дата выхода ролика — её не меняем:
            // старые ролики, опубликованные пачкой, не становятся «новыми сериями»
            publishedAt: sql`coalesce(${contentItems.publishedAt}, ${at})`,
          })
          .where(eq(contentItems.id, id));
        await audit(tx, {
          actorId: teacherId,
          action: 'content.publish',
          entity: 'content_item',
          entityId: id,
        });
        // Плейлист синхронизации, созданный помощником, открывается вместе с первым
        // уроком, который опубликовал преподаватель (ADR 0010). Другие скрытые серии
        // остаются скрытыми.
        const opened = await tx
          .update(collections)
          .set({ status: 'published' })
          .where(
            and(
              eq(collections.status, 'draft'),
              isNull(collections.deletedAt),
              sql`${collections.id} IN (SELECT ${collectionItems.collectionId} FROM ${collectionItems} WHERE ${collectionItems.contentItemId} = ${id})`,
              sql`${collections.id} IN (SELECT ${importRules.targetCollectionId} FROM ${importRules})`,
            ),
          )
          .returning({ id: collections.id });
        for (const c of opened) {
          await audit(tx, {
            actorId: teacherId,
            action: 'collection.publish',
            entity: 'collection',
            entityId: c.id,
            after: { firstLesson: id },
          });
        }
        return { ok: true } as const;
      });
    },
  };
}

export type Studio = ReturnType<typeof createStudio>;
