import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { schema, slugify, type Database } from '@it/db';
import {
  cleanTitle,
  cutText,
  episodeNumber,
  numberTemplate,
  pickText,
  type Locale,
  type LocalizedText,
} from '@it/shared';
import { audit } from './audit';
import { mainLocale } from './main-locale';
import {
  newestFirst,
  parsePlaylistId,
  type PlaylistError,
  type PlaylistResult,
  type PlaylistVideo,
} from './youtube';
import { pgCode } from './pg-error';

const {
  importRules,
  importLog,
  collections,
  collectionExclusions,
  collectionItems,
  contentItems,
  sections,
} = schema;

/**
 * Автосинхронизация плейлистов YouTube («новые серии»).
 *
 * Правило связывает плейлист YouTube с плейлистом на сайте. Обработчик раз в
 * 15 минут читает плейлист и добавляет новые ролики уроками на своё место.
 * Урок, который уже есть на сайте, не дублируется (ключ — id ролика), правки из
 * кабинета не перезаписываются, удалённый преподавателем урок не возвращается.
 * Если ролик пропал из плейлиста, урок на сайте не трогаем — пишем предупреждение.
 *
 * Права (import.manage, content.publish) проверяет вызывающий код; «сразу
 * публиковать» дополнительно проверяет триггер БД import_rules_publish_teacher.
 */

type Fail<E extends string> = { ok: false; error: E };
/** Что сервис сообщает чтению плейлиста: нужно ли название и какие ролики уже есть. */
export type FetchOptions = {
  withTitle: boolean;
  known: (videoIds: string[]) => Promise<ReadonlySet<string>>;
};
type Rule = typeof importRules.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type RuleError = PlaylistError | 'collection_missing' | 'internal';

export const SYNC_INTERVAL_MS = 15 * 60_000;
const MAX_BACKOFF_MS = 6 * 3600_000;
const LOCK_MS = 10 * 60_000;
/** Сколько новых роликов добавлять за один проход; остальные — в следующий, через минуту. */
const MAX_NEW_PER_RUN = 200;
const CONTINUE_AFTER_MS = 60_000;

export type RuleInput = {
  playlist: string;
  /** Плейлист на сайте; null — найти по id плейлиста YouTube или создать новый. */
  collectionId: string | null;
  /** Название нового плейлиста на сайте (если создаём). */
  title?: string | undefined;
  /** release — по дате выхода (новая серия в конец), title — по номеру в названии. */
  numbering: 'release' | 'title';
  /** Образец номера для режима title: «Урок 1», «1-ра дакъа» (см. numberTemplate). */
  numberTemplate?: string | null | undefined;
  publishMode: 'publish' | 'draft';
};

export type Actor = { userId: string; canPublish: boolean };

/**
 * Образец номера в том виде, в каком он хранится: пробелы схлопнуты.
 * null — образца нет; undefined — образец не подходит (нет одного числа и т. п.).
 */
export function cleanTemplate(input: string | null | undefined): string | null | undefined {
  const text = (input ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (!text) return null;
  return numberTemplate(text) ? text : undefined;
}

/** Для журнала сервера: код и текст ошибки БД, без запроса и его параметров. */
function reason(error: unknown): string {
  const e = error as { name?: string; cause?: { code?: string; message?: string } } | null;
  return e?.cause?.code ? `${e.cause.code} ${e.cause.message ?? ''}`.trim() : (e?.name ?? 'Error');
}

type Member = {
  contentItemId: string;
  position: number;
  source: string;
  externalId: string | null;
  title: LocalizedText;
};

const endOf = (members: readonly Member[]) =>
  members.reduce((max, m) => Math.max(max, m.position), -1) + 1;

/**
 * Место по дате выхода. Ролик новее всех роликов этого плейлиста, которые уже
 * есть на сайте, — новая серия, в конец. Старый ролик, добавленный в плейлист
 * позже, встаёт сразу после ближайшего более раннего (или перед ближайшим более
 * поздним). Сравниваются даты с YouTube, а не даты на сайте: у перенесённых при
 * наполнении уроков дата одна на всех.
 */
export function releaseSlot(
  members: readonly Member[],
  releaseOrder: readonly string[],
  index: number,
): number {
  const position = new Map<string, number>();
  for (const m of members) {
    if (m.source === 'youtube' && m.externalId) position.set(m.externalId, m.position);
  }
  const later = releaseOrder.slice(index + 1).find((id) => position.has(id));
  if (later === undefined) return endOf(members);
  for (let i = index - 1; i >= 0; i--) {
    const p = position.get(releaseOrder[i]!);
    if (p !== undefined) return p + 1;
  }
  return position.get(later)!;
}

/**
 * Место по номеру: сразу после последнего урока с номером не больше нового
 * («Урок 3» — после «Урок 2»), иначе перед первым уроком с большим номером.
 * null — в плейлисте сайта нет уроков с номером: судить не по чему.
 */
export function numberSlot(
  members: readonly Member[],
  number: number,
  template: string | null,
  locale: Locale,
): number | null {
  let after = -1;
  let before = Infinity;
  let numbered = false;
  for (const m of members) {
    const n = episodeNumber(pickText(m.title, locale, locale).slice(0, 300), template);
    if (n === null) continue;
    numbered = true;
    if (n <= number) after = Math.max(after, m.position);
    else before = Math.min(before, m.position);
  }
  if (!numbered) return null;
  return after >= 0 ? after + 1 : before;
}

/** Порядок выхода на YouTube: по дате, при равных датах — по порядку плейлиста. */
function byRelease(a: PlaylistVideo, b: PlaylistVideo): number {
  return (
    (a.publishedAt?.getTime() ?? Infinity) - (b.publishedAt?.getTime() ?? Infinity) ||
    (a.position ?? 0) - (b.position ?? 0)
  );
}

/** Предупреждение о неполном проходе: что лектору стоит знать о правиле. */
function warningOf(result: Extract<PlaylistResult, { ok: true }>): string | null {
  if (result.apiError) return `api_${result.apiError}`;
  if (result.tailHidden) return result.via === 'rss' ? 'rss_tail_hidden' : 'playlist_truncated';
  return null;
}

/** Плейлист сайта удалили, пока шёл проход: добавлять остальное некуда. */
class PlaylistGone extends Error {}

export function createYoutubeSync(deps: {
  db: Database;
  fetchPlaylist: (playlistId: string, opts: FetchOptions) => Promise<PlaylistResult>;
  now?: () => Date;
  intervalMs?: number;
  maxNewPerRun?: number;
}) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const interval = deps.intervalMs ?? SYNC_INTERVAL_MS;
  const maxNew = deps.maxNewPerRun ?? MAX_NEW_PER_RUN;

  async function writeLog(
    w: Pick<Database, 'insert'>,
    entry: {
      ruleId: string | null;
      level: 'info' | 'warning' | 'error';
      code: string;
      externalId?: string | null;
      contentItemId?: string | null;
      detail?: string | null;
    },
  ) {
    await w.insert(importLog).values({
      ruleId: entry.ruleId,
      level: entry.level,
      code: entry.code,
      externalId: entry.externalId ?? null,
      contentItemId: entry.contentItemId ?? null,
      detail: entry.detail ? cutText(entry.detail, 300) : null,
      createdAt: now(),
    });
  }

  /** Запись в журнал, если такой же ещё не было (чтобы не повторять каждые 15 минут). */
  async function logOnce(entry: Parameters<typeof writeLog>[1]) {
    const [seen] = await db
      .select({ id: importLog.id })
      .from(importLog)
      .where(
        and(
          entry.ruleId ? eq(importLog.ruleId, entry.ruleId) : isNull(importLog.ruleId),
          eq(importLog.code, entry.code),
          entry.externalId
            ? eq(importLog.externalId, entry.externalId)
            : isNull(importLog.externalId),
        ),
      )
      .limit(1);
    if (!seen) await writeLog(db, entry);
  }

  /** Уроки плейлиста сайта (и черновики, и удалённые: они тоже занимают места). */
  async function membersOf(tx: Tx, collectionId: string): Promise<Member[]> {
    return tx
      .select({
        contentItemId: collectionItems.contentItemId,
        position: collectionItems.position,
        source: contentItems.source,
        externalId: contentItems.externalId,
        title: contentItems.title,
      })
      .from(collectionItems)
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(eq(collectionItems.collectionId, collectionId));
  }

  /** Ролики YouTube, которые уже есть на сайте (в том числе удалённые в кабинете). */
  async function knownVideos(videoIds: string[]): Promise<ReadonlySet<string>> {
    if (videoIds.length === 0) return new Set();
    const rows = await db
      .select({ externalId: contentItems.externalId })
      .from(contentItems)
      .where(and(eq(contentItems.source, 'youtube'), inArray(contentItems.externalId, videoIds)));
    return new Set(rows.flatMap((r) => (r.externalId ? [r.externalId] : [])));
  }

  async function isTeacher(userId: string): Promise<boolean> {
    const rows = await db.execute<{ ok: boolean }>(sql`SELECT is_active_teacher(${userId}) AS ok`);
    return rows.rows[0]?.ok === true;
  }

  async function fail(rule: Rule, error: RuleError) {
    const failures = Math.min(rule.failures + 1, 10_000);
    const backoff = Math.min(interval * 2 ** Math.min(failures - 1, 20), MAX_BACKOFF_MS);
    const at = now();
    const updated = await db
      .update(importRules)
      .set({
        failures,
        lastError: error,
        lastCheckedAt: at,
        nextCheckAt: new Date(at.getTime() + backoff),
        lockedUntil: null,
        // плейлист на сайте удалён — синхронизировать некуда
        ...(error === 'collection_missing' ? { enabled: false } : {}),
      })
      .where(eq(importRules.id, rule.id))
      .returning({ id: importRules.id });
    // в журнал — только смена причины, а не каждая неудачная попытка;
    // правило могли удалить посреди прохода — тогда писать некуда
    if (updated.length && rule.lastError !== error) {
      await writeLog(db, { ruleId: rule.id, level: 'error', code: error });
    }
  }

  async function createLesson(
    tx: Tx,
    video: PlaylistVideo,
    ctx: {
      locale: Locale;
      publish: boolean;
      releasedAt: Date;
      rule: Rule;
      target: { sectionId: string | null };
    },
  ): Promise<string | null> {
    const at = now();
    const title = cleanTitle(video.title, 300) || video.videoId;
    const description = cutText(video.description.trim(), 5000);
    const rows = await tx
      .insert(contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        sectionId: ctx.target.sectionId,
        slug: `${slugify(title)}-${video.videoId}`,
        title: { [ctx.locale]: title } as LocalizedText,
        ...(description ? { description: { [ctx.locale]: description } as LocalizedText } : {}),
        status: ctx.publish ? 'published' : 'draft',
        // Дата — дата выхода ролика на YouTube, и у черновика тоже: при публикации
        // она сохраняется. Давно вышедший ролик не выдаётся за «новую серию».
        publishedAt: ctx.releasedAt,
        ...(ctx.publish ? { verifiedBy: ctx.rule.createdBy, verifiedAt: at } : {}),
        durationSec: video.durationSec,
        source: 'youtube',
        externalId: video.videoId,
        externalUrl: `https://www.youtube.com/watch?v=${video.videoId}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
        createdBy: ctx.rule.createdBy,
      })
      // только «этот ролик уже есть»; другой конфликт (например, адрес) — ошибка в журнал
      .onConflictDoNothing({
        target: [contentItems.source, contentItems.externalId],
        where: sql`${contentItems.externalId} IS NOT NULL`,
      })
      .returning({ id: contentItems.id });
    const id = rows[0]?.id ?? null;
    if (id) {
      await audit(tx, {
        actorId: ctx.rule.createdBy,
        action: ctx.publish ? 'import.youtube.publish' : 'import.youtube.draft',
        entity: 'content_item',
        entityId: id,
        after: { rule: ctx.rule.id, video: video.videoId },
      });
    }
    return id;
  }

  /** Один проход по правилу. Возвращает число добавленных уроков. */
  async function syncRule(rule: Rule): Promise<number> {
    const result = await deps.fetchPlaylist(rule.externalId, {
      withTitle: false,
      known: knownVideos,
    });
    if (!result.ok) {
      await fail(rule, result.error);
      return 0;
    }
    // чтение большого плейлиста могло занять минуты: продлеваем блокировку
    await db
      .update(importRules)
      .set({ lockedUntil: new Date(now().getTime() + LOCK_MS) })
      .where(eq(importRules.id, rule.id));
    const [target] = await db
      .select({ id: collections.id, sectionId: collections.sectionId })
      .from(collections)
      .where(and(eq(collections.id, rule.targetCollectionId), isNull(collections.deletedAt)));
    if (!target) {
      await fail(rule, 'collection_missing');
      return 0;
    }

    const locale = await mainLocale(db);
    let publish = rule.publishMode === 'publish';
    if (publish && !(await isTeacher(rule.createdBy))) {
      // автор правила больше не преподаватель: новое приходит черновиком
      publish = false;
      await logOnce({ ruleId: rule.id, level: 'warning', code: 'publish_needs_teacher' });
    }

    const ids = result.videos.map((v) => v.videoId);
    const existing = ids.length
      ? await db
          .select({
            id: contentItems.id,
            externalId: contentItems.externalId,
            deletedAt: contentItems.deletedAt,
            inTarget: sql<boolean>`EXISTS (SELECT 1 FROM ${collectionItems} ci WHERE ci.collection_id = ${target.id} AND ci.content_item_id = ${contentItems.id})`,
            excluded: sql<boolean>`EXISTS (SELECT 1 FROM ${collectionExclusions} x WHERE x.collection_id = ${target.id} AND x.content_item_id = ${contentItems.id})`,
          })
          .from(contentItems)
          .where(and(eq(contentItems.source, 'youtube'), inArray(contentItems.externalId, ids)))
      : [];
    const byVideo = new Map(existing.map((e) => [e.externalId!, e]));

    // Порядок на сайте — порядок просмотра, от первой серии к последней. Порядок
    // плейлиста YouTube для этого не годится: часть плейлистов идёт «новые сверху».
    const ordered = [...result.videos].sort(byRelease);
    const releaseOrder = ordered.map((v) => v.videoId);

    let added = 0;
    let more = false;
    for (const [index, video] of ordered.entries()) {
      if (added >= maxNew) {
        more = true; // остальное — в следующий проход, через минуту
        break;
      }
      const found = byVideo.get(video.videoId);
      if (found?.deletedAt) continue; // удалён в кабинете — не возвращаем
      if (found?.inTarget || found?.excluded) continue; // уже здесь или команда его отсюда убрала
      try {
        const item = await db.transaction(async (tx) => {
          // одна книга — одна очередь: два обработчика не поставят уроки на одно место
          const alive = await tx.execute(
            sql`SELECT 1 FROM ${collections} WHERE id = ${target.id} AND deleted_at IS NULL FOR UPDATE`,
          );
          if (alive.rows.length === 0) throw new PlaylistGone();
          if (found) {
            // урок могли убрать отсюда уже после начала прохода
            const [gone] = await tx
              .select({ id: collectionExclusions.contentItemId })
              .from(collectionExclusions)
              .where(
                and(
                  eq(collectionExclusions.collectionId, target.id),
                  eq(collectionExclusions.contentItemId, found.id),
                ),
              );
            if (gone) return null;
          }
          // дата выхода на YouTube; будущая (часы расходятся) — не позже «сейчас»
          const releasedAt = new Date(
            Math.min(video.publishedAt?.getTime() ?? Infinity, now().getTime()),
          );

          // урок: уже есть на сайте (например, в «Видео») — берём его, иначе создаём
          let lessonId = found?.id ?? null;
          let created = false;
          if (!lessonId) {
            lessonId = await createLesson(tx, video, { locale, publish, releasedAt, rule, target });
            created = lessonId !== null;
          }
          if (!lessonId) {
            // параллельный проход успел создать урок раньше
            const [row] = await tx
              .select({ id: contentItems.id, deletedAt: contentItems.deletedAt })
              .from(contentItems)
              .where(
                and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, video.videoId)),
              );
            if (!row || row.deletedAt) return null;
            lessonId = row.id;
          }

          const members = await membersOf(tx, target.id);
          if (members.some((m) => m.contentItemId === lessonId)) return null; // уже в плейлисте
          const number =
            rule.numbering === 'title'
              ? episodeNumber(video.title.slice(0, 300), rule.numberTemplate)
              : null;
          const position =
            rule.numbering === 'title'
              ? number === null
                ? endOf(members) // номера нет — в конец, с предупреждением
                : (numberSlot(members, number, rule.numberTemplate, locale) ??
                  releaseSlot(members, releaseOrder, index))
              : releaseSlot(members, releaseOrder, index);
          if (position < endOf(members)) {
            await tx
              .update(collectionItems)
              .set({ position: sql`${collectionItems.position} + 1` })
              .where(
                and(
                  eq(collectionItems.collectionId, target.id),
                  sql`${collectionItems.position} >= ${position}`,
                ),
              );
          }
          await tx
            .insert(collectionItems)
            .values({ collectionId: target.id, contentItemId: lessonId, position });

          if (!created) {
            // ролик уже был на сайте; из «Видео» переносим в раздел плейлиста, без дубля
            const [current] = await tx
              .select({ kind: sections.kind })
              .from(contentItems)
              .innerJoin(sections, eq(sections.id, contentItems.sectionId))
              .where(eq(contentItems.id, lessonId));
            const moved = current?.kind === 'videos' && target.sectionId !== null;
            if (moved) {
              await tx
                .update(contentItems)
                .set({ sectionId: target.sectionId })
                .where(eq(contentItems.id, lessonId));
            }
            await audit(tx, {
              actorId: rule.createdBy,
              action: 'import.youtube.link',
              entity: 'content_item',
              entityId: lessonId,
              after: { rule: rule.id, collection: target.id, position, movedFromVideos: moved },
            });
          }
          await writeLog(tx, {
            ruleId: rule.id,
            level: 'info',
            code: created ? 'added' : 'linked',
            externalId: video.videoId,
            contentItemId: lessonId,
            detail: video.title,
          });
          if (rule.numbering === 'title' && number === null) {
            await writeLog(tx, {
              ruleId: rule.id,
              level: 'warning',
              code: 'number_not_found',
              externalId: video.videoId,
              contentItemId: lessonId,
              detail: video.title,
            });
          }
          return lessonId;
        });
        if (item) added += 1;
      } catch (error) {
        if (error instanceof PlaylistGone) {
          await fail(rule, 'collection_missing');
          return added;
        }
        console.error(`[import] ролик ${video.videoId} не добавлен: ${reason(error)}`);
        // одна запись на ролик, а не каждые 15 минут
        await logOnce({
          ruleId: rule.id,
          level: 'error',
          code: 'item_failed',
          externalId: video.videoId,
          detail: video.title,
        });
      }
    }

    // Пропавшие из плейлиста ролики: урок не трогаем, предупреждаем один раз.
    if (result.complete) {
      const present = new Set(ids);
      const members = await db
        .select({
          externalId: contentItems.externalId,
          id: contentItems.id,
          title: contentItems.title,
        })
        .from(collectionItems)
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .where(
          and(
            eq(collectionItems.collectionId, target.id),
            eq(contentItems.source, 'youtube'),
            isNull(contentItems.deletedAt),
          ),
        );
      for (const m of members) {
        if (m.externalId && !present.has(m.externalId)) {
          await logOnce({
            ruleId: rule.id,
            level: 'warning',
            code: 'missing_in_playlist',
            externalId: m.externalId,
            contentItemId: m.id,
            detail: pickText(m.title, locale, locale) || null,
          });
        }
      }
    }

    const warning = warningOf(result);
    const at = now();
    await db
      .update(importRules)
      .set({
        failures: 0,
        lastError: null,
        lastWarning: warning,
        lastCheckedAt: at,
        lastSuccessAt: at,
        lockedUntil: null,
        nextCheckAt: new Date(at.getTime() + (more ? CONTINUE_AFTER_MS : interval)),
      })
      .where(eq(importRules.id, rule.id));
    if (warning && warning !== rule.lastWarning) {
      await writeLog(db, { ruleId: rule.id, level: 'warning', code: warning });
    }
    if (rule.lastError !== null) {
      await writeLog(db, { ruleId: rule.id, level: 'info', code: 'recovered' });
    }
    return added;
  }

  return {
    /** Что найдётся в плейлисте: для шага «проверить» перед сохранением правила. */
    async preview(input: string): Promise<
      | {
          ok: true;
          playlistId: string;
          title: string | null;
          via: 'api' | 'rss';
          complete: boolean;
          /** Без ключа (или при сбое ключа) новые ролики этого плейлиста не видны. */
          tailHidden: boolean;
          apiError: PlaylistError | null;
          /** На YouTube плейлист идёт «новые сверху» (на сайте будет от первой серии). */
          newestFirst: boolean;
          total: number;
          fresh: number;
          sample: Array<{ title: string; number: number | null }>;
          collection: { id: string; title: LocalizedText } | null;
          ruleExists: boolean;
        }
      | Fail<'bad_playlist' | PlaylistError>
    > {
      const playlistId = parsePlaylistId(input);
      if (!playlistId) return { ok: false, error: 'bad_playlist' };
      const result = await deps.fetchPlaylist(playlistId, { withTitle: true, known: knownVideos });
      if (!result.ok) return result;
      const known = await knownVideos(result.videos.map((v) => v.videoId));
      const [collection] = await db
        .select({ id: collections.id, title: collections.title })
        .from(collections)
        .where(
          and(
            eq(collections.externalSource, 'youtube'),
            eq(collections.externalId, playlistId),
            isNull(collections.deletedAt),
          ),
        );
      const [rule] = await db
        .select({ id: importRules.id })
        .from(importRules)
        .innerJoin(collections, eq(collections.id, importRules.targetCollectionId))
        .where(
          and(
            eq(importRules.source, 'youtube_playlist'),
            eq(importRules.externalId, playlistId),
            // плейлист сайта в корзине подключению заново не мешает
            isNull(collections.deletedAt),
          ),
        );
      return {
        ok: true,
        playlistId,
        title: result.title,
        via: result.via,
        complete: result.complete,
        tailHidden: result.tailHidden,
        apiError: result.apiError ?? null,
        newestFirst: newestFirst(result.videos),
        total: result.videos.length,
        fresh: result.videos.filter((v) => !known.has(v.videoId)).length,
        // пять самых свежих роликов, сначала новые — так видно, как встанет номер
        sample: [...result.videos]
          .sort((a, b) => byRelease(b, a))
          .slice(0, 5)
          .map((v) => ({ title: v.title, number: episodeNumber(v.title) })),
        collection: collection ?? null,
        ruleExists: rule !== undefined,
      };
    },

    async createRule(
      actor: Actor,
      input: RuleInput,
    ): Promise<
      | { ok: true; id: string; collectionId: string }
      | Fail<
          | 'bad_playlist'
          | 'bad_template'
          | 'publish_needs_teacher'
          | 'collection_not_found'
          | 'title_required'
          | 'rule_exists'
        >
    > {
      const playlistId = parsePlaylistId(input.playlist);
      if (!playlistId) return { ok: false, error: 'bad_playlist' };
      const template = input.numbering === 'title' ? cleanTemplate(input.numberTemplate) : null;
      if (template === undefined) return { ok: false, error: 'bad_template' };
      if (input.publishMode === 'publish' && !actor.canPublish) {
        return { ok: false, error: 'publish_needs_teacher' };
      }
      const locale = await mainLocale(db);
      try {
        return await db.transaction(async (tx) => {
          const [dup] = await tx
            .select({ id: importRules.id, trashedAt: collections.deletedAt })
            .from(importRules)
            .innerJoin(collections, eq(collections.id, importRules.targetCollectionId))
            .where(
              and(
                eq(importRules.source, 'youtube_playlist'),
                eq(importRules.externalId, playlistId),
              ),
            )
            .for('update', { of: importRules });
          // плейлист сайта удалили, а его подключают снова: связь переходит на новый
          if (dup && !dup.trashedAt) return { ok: false, error: 'rule_exists' } as const;

          let collectionId = input.collectionId;
          let createdTitle: string | null = null;
          if (collectionId) {
            const [col] = await tx
              .select({ id: collections.id })
              .from(collections)
              .where(
                and(
                  eq(collections.id, collectionId),
                  eq(collections.kind, 'playlist'),
                  isNull(collections.deletedAt),
                ),
              );
            if (!col) return { ok: false, error: 'collection_not_found' } as const;
          } else {
            const [same] = await tx
              .select({ id: collections.id, deletedAt: collections.deletedAt })
              .from(collections)
              .where(
                and(
                  eq(collections.externalSource, 'youtube'),
                  eq(collections.externalId, playlistId),
                ),
              );
            if (same && !same.deletedAt) {
              collectionId = same.id;
            } else {
              const title = cleanTitle(input.title ?? '', 300);
              if (!title) return { ok: false, error: 'title_required' } as const;
              if (same) {
                // id плейлиста YouTube держит удалённый плейлист сайта — переносим его на
                // новый, иначе следующая проверка не найдёт новый и создаст ещё один
                await tx
                  .update(collections)
                  .set({ externalSource: null, externalId: null })
                  .where(eq(collections.id, same.id));
              }
              const [section] = await tx
                .select({ id: sections.id })
                .from(sections)
                .where(eq(sections.kind, 'playlists'))
                .limit(1);
              const [created] = await tx
                .insert(collections)
                .values({
                  kind: 'playlist',
                  sectionId: section?.id ?? null,
                  slug: `${slugify(title)}-${crypto.randomUUID().slice(0, 6)}`,
                  title: { [locale]: title } as LocalizedText,
                  externalSource: 'youtube',
                  externalId: playlistId,
                  externalUrl: `https://www.youtube.com/playlist?list=${playlistId}`,
                  position: sql`(SELECT coalesce(max(position), -1) + 1 FROM ${collections})`,
                  // Плейлист преподавателя — «папка»: слушатель видит его, когда в нём есть
                  // опубликованный урок. Плейлист помощника (название и состав выбрал не
                  // преподаватель) скрыт, пока преподаватель не опубликует в нём урок или
                  // не откроет его сам (showCollection, ADR 0010).
                  status: actor.canPublish ? 'published' : 'draft',
                  // с этой минуты вышедшее — «новые серии», раньше — перенос старого
                  createdAt: now(),
                })
                .returning({ id: collections.id });
              collectionId = created!.id;
              createdTitle = title;
            }
          }

          const values = {
            targetCollectionId: collectionId,
            numbering: input.numbering,
            numberTemplate: template,
            publishMode: input.publishMode,
            createdBy: actor.userId,
            nextCheckAt: now(),
          };
          const [rule] = dup
            ? await tx
                .update(importRules)
                .set({ ...values, enabled: true, failures: 0, lastError: null, lastWarning: null })
                .where(eq(importRules.id, dup.id))
                .returning({ id: importRules.id })
            : await tx
                .insert(importRules)
                .values({ source: 'youtube_playlist', externalId: playlistId, ...values })
                .returning({ id: importRules.id });
          await audit(tx, {
            actorId: actor.userId,
            action: 'import.rule.create',
            entity: 'import_rule',
            entityId: rule!.id,
            after: {
              playlistId,
              collectionId,
              createdCollection: createdTitle,
              numbering: input.numbering,
              numberTemplate: template,
              publishMode: input.publishMode,
            },
          });
          return { ok: true, id: rule!.id, collectionId } as const;
        });
      } catch (error) {
        // то же правило создают одновременно в двух вкладках
        if (pgCode(error) === '23505') return { ok: false, error: 'rule_exists' };
        throw error;
      }
    },

    /**
     * Включить или выключить правило. Включить правило «сразу публиковать»
     * может только преподаватель: иначе редактор вернул бы публикацию,
     * которую преподаватель остановил.
     */
    async setEnabled(
      actor: Actor,
      id: string,
      enabled: boolean,
    ): Promise<{ ok: true } | Fail<'not_found' | 'publish_needs_teacher' | 'collection_trashed'>> {
      const [rule] = await db
        .select({ publishMode: importRules.publishMode, trashedAt: collections.deletedAt })
        .from(importRules)
        .innerJoin(collections, eq(collections.id, importRules.targetCollectionId))
        .where(eq(importRules.id, id));
      if (!rule) return { ok: false, error: 'not_found' };
      if (enabled && rule.trashedAt) return { ok: false, error: 'collection_trashed' };
      if (enabled && rule.publishMode === 'publish' && !actor.canPublish) {
        return { ok: false, error: 'publish_needs_teacher' };
      }
      await db
        .update(importRules)
        .set({ enabled, ...(enabled ? { nextCheckAt: now(), failures: 0 } : {}) })
        .where(eq(importRules.id, id));
      await audit(db, {
        actorId: actor.userId,
        action: enabled ? 'import.rule.enable' : 'import.rule.disable',
        entity: 'import_rule',
        entityId: id,
      });
      return { ok: true };
    },

    /** «Проверить сейчас»: обработчик возьмёт правило в ближайший проход. */
    async checkNow(id: string): Promise<boolean> {
      const rows = await db
        .update(importRules)
        .set({ nextCheckAt: now() })
        .where(and(eq(importRules.id, id), eq(importRules.enabled, true)))
        .returning({ id: importRules.id });
      return rows.length > 0;
    },

    /** Открыть слушателям плейлист сайта, который создал помощник (только преподаватель). */
    async showCollection(
      actor: Actor,
      ruleId: string,
    ): Promise<{ ok: true } | Fail<'not_found' | 'publish_needs_teacher'>> {
      if (!actor.canPublish) return { ok: false, error: 'publish_needs_teacher' };
      return db.transaction(async (tx) => {
        const [rule] = await tx
          .select({ collectionId: importRules.targetCollectionId })
          .from(importRules)
          .where(eq(importRules.id, ruleId));
        if (!rule) return { ok: false, error: 'not_found' } as const;
        const opened = await tx
          .update(collections)
          .set({ status: 'published' })
          .where(
            and(
              eq(collections.id, rule.collectionId),
              eq(collections.status, 'draft'),
              isNull(collections.deletedAt),
            ),
          )
          .returning({ id: collections.id });
        if (opened.length) {
          await audit(tx, {
            actorId: actor.userId,
            action: 'collection.publish',
            entity: 'collection',
            entityId: rule.collectionId,
            after: { rule: ruleId },
          });
        }
        return { ok: true } as const;
      });
    },

    async deleteRule(actor: Actor, id: string): Promise<boolean> {
      const rows = await db
        .delete(importRules)
        .where(eq(importRules.id, id))
        .returning({ id: importRules.id, externalId: importRules.externalId });
      if (rows.length) {
        await audit(db, {
          actorId: actor.userId,
          action: 'import.rule.delete',
          entity: 'import_rule',
          entityId: id,
          before: { playlistId: rows[0]!.externalId },
        });
      }
      return rows.length > 0;
    },

    async rules() {
      // уроки плейлиста: все (кроме удалённых), видимые слушателю и ждущие публикации
      const counts = (status: 'published' | 'draft' | null) =>
        sql<number>`(SELECT count(*)::int FROM ${collectionItems} ci JOIN ${contentItems} i ON i.id = ci.content_item_id WHERE ci.collection_id = ${collections.id} AND i.deleted_at IS NULL${
          status === null ? sql`` : sql` AND i.status = ${status}`
        })`;
      return db
        .select({
          id: importRules.id,
          playlistId: importRules.externalId,
          collection: {
            id: collections.id,
            slug: collections.slug,
            title: collections.title,
            status: collections.status,
          },
          /** Плейлист сайта в корзине: новые серии приходить не будут. */
          trashed: sql<boolean>`${collections.deletedAt} IS NOT NULL`,
          numbering: importRules.numbering,
          numberTemplate: importRules.numberTemplate,
          publishMode: importRules.publishMode,
          enabled: importRules.enabled,
          lastCheckedAt: importRules.lastCheckedAt,
          lastSuccessAt: importRules.lastSuccessAt,
          nextCheckAt: importRules.nextCheckAt,
          lastError: importRules.lastError,
          lastWarning: importRules.lastWarning,
          lessons: counts(null),
          published: counts('published'),
          drafts: counts('draft'),
        })
        .from(importRules)
        .innerJoin(collections, eq(collections.id, importRules.targetCollectionId))
        .orderBy(importRules.createdAt);
    },

    /** Плейлисты сайта, в которые можно направить синхронизацию. */
    async targets(): Promise<Array<{ id: string; title: LocalizedText }>> {
      return db
        .select({ id: collections.id, title: collections.title })
        .from(collections)
        .where(and(eq(collections.kind, 'playlist'), isNull(collections.deletedAt)))
        .orderBy(collections.position, collections.createdAt);
    },

    /**
     * Обработать все правила, которым пора. Несколько обработчиков не возьмут
     * одно правило (FOR UPDATE SKIP LOCKED + блокировка на 10 минут).
     */
    async runDue(): Promise<{ rules: number; added: number }> {
      let rules = 0;
      let added = 0;
      for (;;) {
        const at = now();
        const claimed = await db.execute<{ id: string }>(sql`
          UPDATE ${importRules} SET locked_until = ${new Date(at.getTime() + LOCK_MS)}
          WHERE id = (
            SELECT id FROM ${importRules}
            WHERE enabled AND next_check_at <= ${at}
              AND (locked_until IS NULL OR locked_until < ${at})
            ORDER BY next_check_at
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          )
          RETURNING id`);
        const id = claimed.rows[0]?.id;
        if (!id) break;
        const [rule] = await db.select().from(importRules).where(eq(importRules.id, id));
        if (!rule) continue;
        rules += 1;
        try {
          added += await syncRule(rule);
        } catch (error) {
          // сбой посреди прохода: причина — в журнал, попытки — реже, остальные правила — дальше
          console.error(`[import] правило ${rule.id}: ${reason(error)}`);
          try {
            await fail(rule, 'internal');
          } catch {
            throw error; // БД недоступна: блокировка истечёт сама, обработчик повторит позже
          }
        }
      }
      return { rules, added };
    },
  };
}

export type YoutubeSync = ReturnType<typeof createYoutubeSync>;
