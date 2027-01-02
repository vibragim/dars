import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { schema, slugify, type Database } from '@it/db';
import { cleanTitle, cutText, type Locale, type LocalizedText } from '@it/shared';
import { audit } from './audit';
import { lessonVersion, versionColumns } from './lesson-version';
import { mainLocale } from './main-locale';
import { lockVideo, videosOnSite, type OnSite } from './video-usage';
import {
  MAX_ENTRIES,
  MAX_LINKS,
  canonicalLink,
  embedSrc,
  externalIdOf,
  parseVideoLink,
  refKey,
  splitLinks,
  watchUrl,
  type LinkError,
  type Platform,
  type VideoRef,
} from './video-links';
import type { MetaError, Resolved, VideoMeta } from './video-meta';
import { pgCode, pgConstraint } from './pg-error';
import { trashEdge } from './trash';

const { contentItems, collections, collectionItems, sections, importLog } = schema;

/**
 * Импорт по ссылкам: человек вставляет ссылки на ролики YouTube, VK Видео или
 * Rutube, видит, что найдено, и добавляет уроки черновиками — в «Видео» или в
 * плейлист. Опубликует их преподаватель. Ролик, который уже есть на сайте
 * (уроком или плеером другого урока), второй раз не добавляется.
 *
 * Данные ролика сервер получает сам при каждом шаге (resolve), а не берёт из
 * запроса: в черновик попадает то, что отдала площадка. Права (import.manage)
 * проверяет вызывающий код.
 */

type Fail<E extends string> = { ok: false; error: E };
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type LinkTarget = { kind: 'videos' } | { kind: 'playlist'; collectionId: string };
export type ItemError =
  LinkError | MetaError | 'title_required' | 'collection_not_found' | 'internal';

export type PreviewItem = {
  /** Номер ссылки в списке, с 1. */
  n: number;
  /** Что вставили (укорочено) — чтобы человек узнал свою строку. */
  input: string;
} & (
  | {
      status: 'ready';
      key: string;
      /** Ссылка для шага «добавить» (разбирается в тот же ролик). */
      link: string;
      platform: Platform;
      short: boolean;
      /** null — площадка не отдала название (VK): его впишет человек. */
      title: string | null;
      durationSec: number | null;
      publishedAt: string | null;
      partial: boolean;
      blockedInRu: boolean;
    }
  | { status: 'exists'; key: string; link: string; platform: Platform; lesson: OnSite }
  | { status: 'repeat'; key: string; link: string; of: number }
  | { status: 'error'; error: ItemError; link: string | null }
);

type Analyzed =
  | { n: number; input: string; status: 'ready'; ref: VideoRef; meta: VideoMeta }
  | { n: number; input: string; status: 'exists'; ref: VideoRef; lesson: OnSite }
  | { n: number; input: string; status: 'repeat'; ref: VideoRef; of: number }
  | { n: number; input: string; status: 'error'; ref: VideoRef | null; error: ItemError };

const INPUT_SHOWN = 200;
const TITLE_MAX = 300;
const DESCRIPTION_MAX = 5000;
const shorten = (input: string) =>
  input.length > INPUT_SHOWN ? `${input.slice(0, INPUT_SHOWN - 1)}…` : input;

/** Ссылка на ролик для журнала — без ключа закрытого ролика Rutube. */
const journalLink = (ref: VideoRef) =>
  watchUrl(ref.platform === 'rutube' ? { ...ref, key: null } : ref);

/** Плейлист удалили, пока шло добавление. */
class PlaylistGone extends Error {}

/** Хвост адреса урока: у YouTube — id ролика (как у синхронизации), иначе случайный. */
function slugTail(ref: VideoRef, random: boolean): string {
  return ref.platform === 'youtube' && !random
    ? ref.id
    : crypto.randomUUID().replace(/-/g, '').slice(0, 8);
}

/**
 * Сайт чужой ссылки — для журнала. Путь и параметры не храним: в них бывают
 * ключи доступа и личные данные.
 */
function siteOf(input: string): string | null {
  const text = input.trim();
  if (text.startsWith('<') || /\s/.test(text)) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname;
    return /^[a-z0-9.-]{3,100}$/i.test(host) && host.includes('.')
      ? host.replace(/^www\./, '')
      : null;
  } catch {
    return null;
  }
}

export function createLinkImport(deps: {
  db: Database;
  resolve: (refs: VideoRef[]) => Promise<Resolved>;
  now?: () => Date;
}) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  /**
   * Урок удалили насовсем: 30 дней в корзине прошли, от него осталась запись,
   * чтобы синхронизация YouTube не вернула его сама. Вручную по ссылке ролик
   * добавить можно: это новый урок, а не прежний.
   */
  const gone = (lesson: OnSite) =>
    lesson.deletedAt !== null && lesson.deletedAt <= trashEdge(now());

  async function analyze(
    links: readonly string[],
  ): Promise<{ ok: true; items: Analyzed[]; youtube: Resolved['youtube'] } | Fail<'too_many'>> {
    const items: Analyzed[] = [];
    const firstOf = new Map<string, number>();
    const parsed = links.map((input, i) => ({ n: i + 1, input, link: parseVideoLink(input) }));
    const refs = parsed.flatMap((p) => (p.link.ok ? [p.link.ref] : []));
    // лимит — на ролики, о которых спрашиваем площадки, в каком бы виде их ни прислали
    if (refs.length > MAX_LINKS) return { ok: false, error: 'too_many' };
    const onSite = await videosOnSite(db, refs);

    const pending: Array<{ n: number; input: string; ref: VideoRef }> = [];
    for (const { n, input, link } of parsed) {
      if (!link.ok) {
        items.push({ n, input, status: 'error', ref: null, error: link.error });
        continue;
      }
      const key = refKey(link.ref);
      const of = firstOf.get(key);
      if (of !== undefined) {
        items.push({ n, input, status: 'repeat', ref: link.ref, of });
        continue;
      }
      firstOf.set(key, n);
      const lesson = onSite.get(key);
      if (lesson && !gone(lesson)) {
        items.push({ n, input, status: 'exists', ref: link.ref, lesson });
        continue;
      }
      pending.push({ n, input, ref: link.ref });
    }

    let youtube: Resolved['youtube'] = null;
    if (pending.length) {
      const resolved = await deps.resolve(pending.map((p) => p.ref));
      youtube = resolved.youtube;
      for (const { n, input, ref } of pending) {
        const r = resolved.results.get(refKey(ref)) ?? { ok: false, error: 'unavailable' };
        items.push(
          r.ok
            ? { n, input, status: 'ready', ref, meta: r.meta }
            : { n, input, status: 'error', ref, error: r.error },
        );
      }
    }
    items.sort((a, b) => a.n - b.n);
    return { ok: true, items, youtube };
  }

  async function writeLog(
    w: Pick<Database, 'insert'>,
    entry: {
      level: 'info' | 'error';
      code: string;
      externalId?: string | null;
      contentItemId?: string | null;
      detail?: string | null;
    },
  ) {
    await w.insert(importLog).values({
      origin: 'links',
      ruleId: null,
      level: entry.level,
      code: entry.code,
      externalId: entry.externalId ?? null,
      contentItemId: entry.contentItemId ?? null,
      detail: entry.detail ? cutText(entry.detail, 300) : null,
      createdAt: now(),
    });
  }

  /** Один черновик в своей транзакции: сбой одного ролика не мешает остальным. */
  async function createDraft(
    actorId: string,
    item: { ref: VideoRef; meta: VideoMeta; title: string },
    place: { sectionId: string | null; collectionId: string | null },
    locale: Locale,
    randomSlug: boolean,
  ): Promise<string | null> {
    const { ref, meta } = item;
    return db.transaction(async (tx: Tx) => {
      await lockVideo(tx, ref);
      if (place.collectionId) {
        // одна очередь на плейлист: два импорта не поставят уроки на одно место
        const [open] = await tx
          .select({ id: collections.id })
          .from(collections)
          .where(and(eq(collections.id, place.collectionId), isNull(collections.deletedAt)))
          .for('update');
        if (!open) throw new PlaylistGone();
      }
      // ролик мог появиться, пока его проверяли: уроком или плеером другого урока
      const there = (await videosOnSite(tx, [ref])).get(refKey(ref));
      if (there && !gone(there)) return null;
      if (there) {
        // запись об удалённом занимает ролик: новый урок встаёт вместо неё
        await tx
          .delete(contentItems)
          .where(and(eq(contentItems.id, there.id), lte(contentItems.deletedAt, trashEdge(now()))));
      }
      const description = cutText(meta.description.trim(), DESCRIPTION_MAX);
      const publishedAt = meta.publishedAt
        ? new Date(Math.min(meta.publishedAt.getTime(), now().getTime()))
        : null;
      const rows = await tx
        .insert(contentItems)
        .values({
          type: ref.short ? 'short' : 'lesson',
          format: 'video',
          sectionId: place.sectionId,
          slug: `${slugify(item.title)}-${slugTail(ref, randomSlug)}`,
          title: { [locale]: item.title } as LocalizedText,
          ...(description ? { description: { [locale]: description } as LocalizedText } : {}),
          status: 'draft',
          // дата выхода на площадке; при публикации она сохраняется (ADR 0010)
          publishedAt,
          durationSec: meta.durationSec,
          source: ref.platform,
          externalId: externalIdOf(ref),
          externalUrl: watchUrl(ref),
          embedUrl: embedSrc(ref),
          thumbnailUrl:
            ref.platform === 'youtube'
              ? `https://i.ytimg.com/vi/${ref.id}/hqdefault.jpg`
              : meta.thumbnailUrl,
          createdBy: actorId,
        })
        // только «этот ролик уже есть» (импорт в соседней вкладке); другой конфликт — ошибка
        .onConflictDoNothing({
          target: [contentItems.source, contentItems.externalId],
          where: sql`${contentItems.externalId} IS NOT NULL`,
        })
        .returning({ id: contentItems.id });
      const id = rows[0]?.id ?? null;
      if (!id) return null;
      if (place.collectionId) {
        await tx.insert(collectionItems).values({
          collectionId: place.collectionId,
          contentItemId: id,
          position: sql`(SELECT coalesce(max(${collectionItems.position}), -1) + 1 FROM ${collectionItems} WHERE ${collectionItems.collectionId} = ${place.collectionId})`,
        });
      }
      await audit(tx, {
        actorId,
        action: 'import.link.draft',
        entity: 'content_item',
        entityId: id,
        after: {
          platform: ref.platform,
          externalId: externalIdOf(ref),
          collection: place.collectionId,
        },
      });
      await writeLog(tx, {
        level: 'info',
        code: 'link_added',
        externalId: refKey(ref),
        contentItemId: id,
        detail: item.title,
      });
      return id;
    });
  }

  return {
    /** Шаг «проверить»: что найдётся по ссылкам, без изменений в базе. */
    async preview(
      text: string,
    ): Promise<
      { ok: true; items: PreviewItem[]; youtube: Resolved['youtube'] } | Fail<'empty' | 'too_many'>
    > {
      const split = splitLinks(text);
      if (!split.ok) return split;
      const analyzed = await analyze(split.links);
      if (!analyzed.ok) return analyzed;
      const { items, youtube } = analyzed;
      return {
        ok: true,
        youtube,
        items: items.map((item): PreviewItem => {
          const base = { n: item.n, input: shorten(item.input) };
          switch (item.status) {
            case 'ready':
              return {
                ...base,
                status: 'ready',
                key: refKey(item.ref),
                link: canonicalLink(item.ref),
                platform: item.ref.platform,
                short: item.ref.short,
                // как в черновике: кабинет пришлёт это название обратно
                title: item.meta.title ? cutText(item.meta.title, TITLE_MAX) : null,
                durationSec: item.meta.durationSec,
                publishedAt: item.meta.publishedAt?.toISOString() ?? null,
                partial: item.meta.partial,
                blockedInRu: item.meta.blockedInRu,
              };
            case 'exists':
              return {
                ...base,
                status: 'exists',
                key: refKey(item.ref),
                link: canonicalLink(item.ref),
                platform: item.ref.platform,
                lesson: item.lesson,
              };
            case 'repeat':
              return {
                ...base,
                status: 'repeat',
                key: refKey(item.ref),
                link: canonicalLink(item.ref),
                of: item.of,
              };
            case 'error':
              return {
                ...base,
                status: 'error',
                error: item.error,
                link: item.ref ? canonicalLink(item.ref) : null,
              };
          }
        }),
      };
    },

    /**
     * Шаг «добавить»: черновики из выбранных ссылок. Сервер заново проверяет
     * каждую ссылку: между шагами ролик могли удалить или добавить в соседней вкладке.
     * title — название, которое человек видел или вписал: оно важнее названия с площадки.
     */
    async run(
      actor: { userId: string },
      input: {
        items: ReadonlyArray<{ link: string; title?: string | undefined }>;
        /**
         * Ссылки, которые проверка показала ошибками. Сервер проверяет их
         * заново и пишет ошибки в журнал. Уроками они не становятся, даже если
         * ролик уже открылся: человек их не выбирал. В ответе n считает общий
         * список: сначала items, затем report.
         */
        report?: readonly string[] | undefined;
        target: LinkTarget;
      },
    ): Promise<
      | {
          ok: true;
          /** seen — версия урока: с ней его показывают слушателям (ADR 0025). */
          added: Array<{ n: number; id: string; title: string; seen: string }>;
          skipped: Array<{ n: number; input: string; status: 'exists' | 'repeat' }>;
          failed: Array<{ n: number; input: string; error: ItemError }>;
        }
      | Fail<'empty' | 'too_many' | 'collection_not_found'>
    > {
      const report = input.report ?? [];
      if (input.items.length === 0) return { ok: false, error: 'empty' };
      if (input.items.length > MAX_LINKS || report.length > MAX_ENTRIES) {
        return { ok: false, error: 'too_many' };
      }

      const sectionRows = await db
        .select({ id: sections.id, kind: sections.kind })
        .from(sections)
        .where(inArray(sections.kind, ['videos', 'shorts']))
        // разделов одного вида может быть несколько: берём первый видимый, как во вкладке
        .orderBy(desc(sections.visible), asc(sections.position), asc(sections.key));
      const sectionOf = (kind: 'videos' | 'shorts') =>
        sectionRows.find((s) => s.kind === kind)?.id ?? null;
      let playlist: { id: string; sectionId: string | null } | null = null;
      if (input.target.kind === 'playlist') {
        const [col] = await db
          .select({ id: collections.id, sectionId: collections.sectionId })
          .from(collections)
          .where(
            and(
              eq(collections.id, input.target.collectionId),
              eq(collections.kind, 'playlist'),
              isNull(collections.deletedAt),
            ),
          );
        if (!col) return { ok: false, error: 'collection_not_found' };
        playlist = col;
      }

      const locale = await mainLocale(db);
      const analyzed = await analyze([...input.items.map((i) => i.link), ...report]);
      if (!analyzed.ok) return analyzed;
      const chosen = input.items.length;
      const added: Array<{ n: number; id: string; title: string }> = [];
      const skipped: Array<{ n: number; input: string; status: 'exists' | 'repeat' }> = [];
      const failed: Array<{ n: number; input: string; error: ItemError }> = [];
      const fail = async (item: Analyzed, error: ItemError) => {
        failed.push({ n: item.n, input: shorten(item.input), error });
        // вставленный текст в журнал не пишем: только ссылку, собранную из id
        // ролика, а для чужой ссылки — её сайт
        await writeLog(db, {
          level: 'error',
          code: error,
          externalId: item.ref ? refKey(item.ref) : null,
          detail: item.ref
            ? journalLink(item.ref)
            : error === 'not_link'
              ? null
              : siteOf(item.input),
        });
      };

      for (const item of analyzed.items) {
        if (item.n > chosen) {
          // строка без ссылки (not_link) в журнале ничего не скажет
          if (item.status === 'error' && item.error !== 'not_link') await fail(item, item.error);
          continue;
        }
        if (item.status === 'exists' || item.status === 'repeat') {
          skipped.push({ n: item.n, input: shorten(item.input), status: item.status });
          continue;
        }
        if (item.status === 'error') {
          await fail(item, item.error);
          continue;
        }
        // название, вписанное человеком, важнее названия с площадки
        const title =
          cleanTitle(input.items[item.n - 1]?.title ?? '', TITLE_MAX) ||
          cleanTitle(item.meta.title ?? '', TITLE_MAX);
        if (!title) {
          await fail(item, 'title_required');
          continue;
        }
        // Shorts — всегда в свой раздел, не в плейлист
        const place =
          item.ref.short || !playlist
            ? { sectionId: sectionOf(item.ref.short ? 'shorts' : 'videos'), collectionId: null }
            : { sectionId: playlist.sectionId, collectionId: playlist.id };
        let id: string | null = null;
        try {
          try {
            id = await createDraft(actor.userId, { ...item, title }, place, locale, false);
          } catch (error) {
            // адрес урока занят другим уроком — берём адрес со случайным хвостом
            if (pgCode(error) !== '23505' || pgConstraint(error) !== 'content_items_slug_uq') {
              throw error;
            }
            id = await createDraft(actor.userId, { ...item, title }, place, locale, true);
          }
        } catch (error) {
          if (error instanceof PlaylistGone) {
            await fail(item, 'collection_not_found');
            continue;
          }
          console.error(`[import] ссылка ${item.n}: ${pgCode(error) ?? 'Error'}`);
          await fail(item, 'internal');
          continue;
        }
        if (id) added.push({ n: item.n, id, title });
        else skipped.push({ n: item.n, input: shorten(item.input), status: 'exists' });
      }
      const rows = added.length
        ? await db
            .select({ id: contentItems.id, ...versionColumns })
            .from(contentItems)
            .where(
              inArray(
                contentItems.id,
                added.map((a) => a.id),
              ),
            )
        : [];
      const seen = new Map(rows.map((r) => [r.id, lessonVersion(r)]));
      return {
        ok: true,
        added: added.map((a) => ({ ...a, seen: seen.get(a.id) ?? '' })),
        skipped,
        failed,
      };
    },
  };
}

export type LinkImport = ReturnType<typeof createLinkImport>;
