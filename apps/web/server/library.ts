import { and, asc, count, desc, eq, inArray, isNull, ne, notExists, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { telegramPost, type LocalizedText } from '@it/shared';
import { allowedThumbnail } from './video-meta';
import { inVisibleSection, visibleCollection, visibleItem } from './visibility';

const { sections, collections, collectionItems, contentItems, mediaAssets, attachments } = schema;

/**
 * Чтение библиотеки для слушателя. Видно только опубликованное и не удалённое;
 * разделы — только видимые. Права здесь не нужны: это открытый контент,
 * который видит и гость (матрица прав: content.view).
 */

export type SectionKind = 'playlists' | 'videos' | 'shorts' | 'audio';
export type SectionLink = { key: string; label: LocalizedText };
export type Section = { key: string; kind: SectionKind; label: LocalizedText };

export type CollectionCard = {
  slug: string;
  title: LocalizedText;
  isBook: boolean;
  itemCount: number;
  cover: string | null;
  /**
   * Когда вышла последняя серия — для бейджа «Новая серия». Считаются только
   * уроки, вышедшие после появления плейлиста на сайте: плейлист, перенесённый
   * целиком, не выглядит как «все серии новые». null — таких уроков нет.
   */
  latestEpisodeAt: Date | null;
};

export type ItemCard = {
  slug: string;
  type: 'lesson' | 'short' | 'article' | 'document' | 'live_recording';
  format: 'video' | 'audio' | null;
  title: LocalizedText;
  durationSec: number | null;
  publishedAt: Date | null;
  cover: string | null;
};

/** Материал урока или плейлиста (PDF, Word), подтверждённый преподавателем. */
export type PublicAttachment = {
  id: string;
  title: LocalizedText;
  kind: 'pdf' | 'document';
  sizeBytes: number;
};

export type Embed =
  | { provider: 'youtube'; videoId: string; vertical: boolean }
  | { provider: 'vk' | 'rutube'; src: string; vertical: boolean };

export type Lesson = ItemCard & {
  id: string;
  description: LocalizedText | null;
  externalUrl: string | null;
  embed: Embed | null;
  /** Аудио урока в Telegram: ссылка на пост (ADR 0016). */
  audioLink: string | null;
  bookChapter: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  updatedAt: Date;
  /** Раздел «Лекций», куда ведёт «назад» у урока вне плейлистов. */
  section: SectionLink | null;
  attachments: PublicAttachment[];
  collection: {
    slug: string;
    /** Аудиосерия из Telegram открывает урок на вкладке «Аудио». */
    kind: (typeof schema.collections.$inferSelect)['kind'];
    title: LocalizedText;
    position: number;
    total: number;
    prev: { slug: string; title: LocalizedText } | null;
    next: { slug: string; title: LocalizedText } | null;
    /** Уроки рядом с этим — список под плеером; offset — сколько уроков до них. */
    around: { offset: number; items: ItemCard[] };
    /** Материалы всего плейлиста, например книга: в уроке их читают, не уходя к плейлисту. */
    attachments: PublicAttachment[];
  } | null;
};

/**
 * Порог «новой серии» внутри плейлиста: не раньше срока из настроек и строго
 * позже появления плейлиста на сайте (перенесённое вместе с ним — не новое).
 */
export function episodeSince(since: Date | null, listedAt: Date | null): Date | null {
  if (!since) return null;
  return listedAt ? new Date(Math.max(since.getTime(), listedAt.getTime() + 1)) : since;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
export const RUTUBE_ID = /^[0-9a-f]{32}$/;
export const VK_VIDEO_ID = /^-?\d{1,12}_\d{1,12}$/;
const VK_HOSTS = new Set(['vk.com', 'vk.ru', 'vkvideo.ru']);

/** Обложка ролика отдаётся через наш сервер (без внешних CDN у слушателя). */
export function coverFor(item: { source: string; externalId: string | null }): string | null {
  const id = item.externalId;
  if (!id) return null;
  if (item.source === 'youtube' && YOUTUBE_ID.test(id)) return `/media/yt/${id}`;
  if (item.source === 'rutube' && RUTUBE_ID.test(id)) return `/media/rt/${id}`;
  if (item.source === 'vk' && VK_VIDEO_ID.test(id)) return `/media/vk/${id}`;
  return null;
}

/** Обложка, загруженная в кабинете. */
export const ownCover = (assetId: string | null): string | null =>
  assetId ? `/media/cover/${assetId}` : null;

/**
 * Встраиваемый плеер. Ссылку VK Видео или Rutube принимаем только с их доменов
 * и только https: адрес пишет команда в кабинете, но в iframe попадёт лишь то,
 * что разрешено CSP. Иначе — YouTube (youtube-nocookie) по videoId.
 */
export function embedFor(item: {
  type: string;
  source: string;
  externalId: string | null;
  embedUrl: string | null;
}): Embed | null {
  const vertical = item.type === 'short';
  if (item.embedUrl) {
    try {
      const url = new URL(item.embedUrl);
      if (url.protocol === 'https:') {
        if (VK_HOSTS.has(url.hostname) && url.pathname === '/video_ext.php') {
          return { provider: 'vk', src: url.toString(), vertical };
        }
        if (url.hostname === 'rutube.ru' && /^\/play\/embed\/[a-f0-9]{32}\/?$/.test(url.pathname)) {
          return { provider: 'rutube', src: url.toString(), vertical };
        }
      }
    } catch {
      // неверная ссылка — пробуем YouTube
    }
  }
  if (item.source === 'youtube' && item.externalId && YOUTUBE_ID.test(item.externalId)) {
    return { provider: 'youtube', videoId: item.externalId, vertical };
  }
  return null;
}

/** Сколько уроков серии показывать под плеером. */
const AROUND = 8;

/**
 * Порядок уроков в плейлисте. Места могут совпасть (правка вручную, старые
 * данные) — тогда по дате и адресу, чтобы «следующая серия» была одной и той же.
 */
const inListOrder = [
  asc(collectionItems.position),
  asc(contentItems.publishedAt),
  asc(contentItems.slug),
] as const;

/**
 * Материалы, которые видит слушатель: подтверждённые преподавателем и с готовым
 * файлом. Видимость самого урока или плейлиста проверяет вызывающий код.
 */
async function publicAttachments(
  db: Database,
  owner: { lessonId: string } | { collectionId: string },
): Promise<PublicAttachment[]> {
  const rows = await db
    .select({
      id: attachments.id,
      title: attachments.title,
      kind: mediaAssets.kind,
      sizeBytes: mediaAssets.sizeBytes,
    })
    .from(attachments)
    .innerJoin(mediaAssets, eq(mediaAssets.id, attachments.mediaAssetId))
    .where(
      and(
        'lessonId' in owner
          ? eq(attachments.contentItemId, owner.lessonId)
          : eq(attachments.collectionId, owner.collectionId),
        sql`${attachments.verifiedAt} IS NOT NULL`,
        eq(mediaAssets.status, 'ready'),
        inArray(mediaAssets.kind, ['pdf', 'document']),
      ),
    )
    .orderBy(asc(attachments.position), asc(attachments.createdAt), asc(attachments.id));
  return rows.map((r) => ({ ...r, kind: r.kind as PublicAttachment['kind'] }));
}

const cardColumns = {
  slug: contentItems.slug,
  type: contentItems.type,
  format: contentItems.format,
  title: contentItems.title,
  durationSec: contentItems.durationSec,
  publishedAt: contentItems.publishedAt,
  source: contentItems.source,
  externalId: contentItems.externalId,
  // своя обложка урока, а у аудио без неё — обложка серии: иначе все уроки на одно лицо.
  // Имена таблиц — текстом: в запросе из одной таблицы drizzle их опускает
  coverAssetId: sql<string | null>`coalesce(content_items.cover_asset_id,
    CASE WHEN content_items.format = 'audio' THEN (
      SELECT cv.cover_asset_id FROM collection_items cv_i
      JOIN collections cv ON cv.id = cv_i.collection_id
      WHERE cv_i.content_item_id = content_items.id AND cv.cover_asset_id IS NOT NULL
        AND cv.status = 'published' AND cv.deleted_at IS NULL
      ORDER BY cv.position, cv.slug LIMIT 1) END)`,
};

function toCard(row: {
  slug: string;
  type: ItemCard['type'];
  format: ItemCard['format'];
  title: LocalizedText;
  durationSec: number | null;
  publishedAt: Date | null;
  source: string;
  externalId: string | null;
  coverAssetId: string | null;
}): ItemCard {
  const { source, externalId, coverAssetId, ...rest } = row;
  return { ...rest, cover: ownCover(coverAssetId) ?? coverFor({ source, externalId }) };
}

/**
 * У каких материалов бывает аудио и вкладки «Видео» и «Аудио» на странице урока
 * (ADR 0016; дублирует CHECK content_items_audio_link_type в БД).
 */
export const AUDIO_TYPES: ReadonlySet<string> = new Set(['lesson', 'live_recording']);

/**
 * Циклы урока по порядку: сначала плейлисты, затем аудиосерии. Лекция с видео и
 * аудио лежит и в плейлисте YouTube, и в серии из Telegram (ADR 0016): без
 * подсказки ведём по плейлисту — на сайте звучит его видео.
 */
const membershipOrder = [
  sql`${collections.kind} = 'audio_series'`,
  asc(collections.position),
  asc(collections.slug),
];

/** Циклы: плейлисты и аудиосерии. По ним ведёт «Продолжить» и считается «Что нового». */
export const CYCLE_KINDS = ['playlist', 'audio_series'] as const;
export type CycleKind = (typeof CYCLE_KINDS)[number];

/** Запись истории прослушивания для «Продолжить». */
export type Listened = {
  slug: string;
  completed: boolean;
  positionSec: number;
  /** Длительность, которую сообщил плеер, — если у урока своей нет. */
  durationSec?: number | null | undefined;
};

export type ResumeCard = ItemCard & {
  /** Сохранённое место; 0 — урок ещё не начат (следующий в цикле). */
  positionSec: number;
  /** Цикл, по которому ведём, — для подписи и ссылки ?list=. */
  collection: { slug: string; title: LocalizedText } | null;
};

/**
 * «Продолжить»: где человек остановился в каждом цикле. `history` — сначала
 * самое свежее, только значимые записи (дослушан или прослушано от 10 с).
 *
 * - Один цикл — одна карточка; карточки идут по последнему действию в цикле.
 * - Записи цикла смотрим от свежей к старой и берём первую, которая куда-то
 *   ведёт: недослушанный урок — он сам, с сохранённого места; дослушанный —
 *   следующий видимый урок цикла, который ещё не дослушан. Так место не
 *   теряется, если человек вне очереди послушал последний (новый) урок.
 *   Если никуда не ведёт ни одна запись, человек дошёл до конца — карточки нет.
 * - Урок сразу в нескольких циклах относим к тому, где у человека больше
 *   записей; при равенстве — к первому по порядку плейлистов, как в плеере.
 * - Урок вне циклов — только если недослушан. Shorts не продолжаем и
 *   «следующим» не считаем, даже если они лежат внутри плейлиста.
 * - Завершённый цикл (finished_at) остаётся: отметка убирает его только из
 *   «Что нового».
 */
export async function resumeFrom(
  db: Database,
  history: readonly Listened[],
  limit: number,
): Promise<ResumeCard[]> {
  if (limit <= 0 || history.length === 0) return [];
  // Shorts не продолжаем и «следующим» не считаем, даже внутри плейлиста
  const continuable = and(visibleItem, ne(contentItems.type, 'short'));
  const slugs = [...new Set(history.map((h) => h.slug))];
  const memberships = await db
    .select({
      slug: contentItems.slug,
      cycle: collections.id,
      cycleSlug: collections.slug,
      cycleTitle: collections.title,
    })
    .from(collectionItems)
    .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
    .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
    .where(
      and(
        inArray(contentItems.slug, slugs),
        continuable,
        visibleCollection,
        inArray(collections.kind, CYCLE_KINDS),
      ),
    )
    .orderBy(...membershipOrder);
  const options = new Map<string, string[]>(); // урок → его циклы по порядку
  const cycles = new Map<string, { slug: string; title: LocalizedText }>();
  const weight = new Map<string, number>(); // цикл → сколько в нём записей человека
  for (const m of memberships) {
    options.set(m.slug, [...(options.get(m.slug) ?? []), m.cycle]);
    cycles.set(m.cycle, { slug: m.cycleSlug, title: m.cycleTitle });
    weight.set(m.cycle, (weight.get(m.cycle) ?? 0) + 1);
  }
  const cycleOf = (slug: string) =>
    options
      .get(slug)
      ?.reduce((best, c) => ((weight.get(c) ?? 0) > (weight.get(best) ?? 0) ? c : best));

  // записи по циклам (урок вне циклов — сам по себе), в порядке последнего действия
  const groups = new Map<string, { cycle: string | undefined; records: Listened[] }>();
  for (const h of history) {
    const cycle = cycleOf(h.slug);
    const key = cycle ?? `item:${h.slug}`;
    const group = groups.get(key);
    if (group) group.records.push(h);
    else groups.set(key, { cycle, records: [h] });
  }

  // порядок уроков — только у циклов, где есть дослушанные уроки
  const toFollow = [...groups.values()].flatMap((g) =>
    g.cycle && g.records.some((r) => r.completed) ? [g.cycle] : [],
  );
  const lists = new Map<string, string[]>();
  if (toFollow.length > 0) {
    const rows = await db
      .select({ cycle: collectionItems.collectionId, slug: contentItems.slug })
      .from(collectionItems)
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(and(inArray(collectionItems.collectionId, toFollow), continuable))
      .orderBy(asc(collectionItems.collectionId), ...inListOrder);
    for (const r of rows) {
      const list = lists.get(r.cycle);
      if (list) list.push(r.slug);
      else lists.set(r.cycle, [r.slug]);
    }
  }

  const done = new Set(history.filter((h) => h.completed).map((h) => h.slug));
  const chosen = new Map<string, string | undefined>(); // урок → цикл, по которому ведём
  for (const { cycle, records } of groups.values()) {
    for (const r of records) {
      let slug: string | undefined;
      if (!r.completed) slug = r.slug;
      else if (cycle) {
        const list = lists.get(cycle) ?? [];
        const at = list.indexOf(r.slug);
        slug = at < 0 ? undefined : list.slice(at + 1).find((s) => !done.has(s));
      }
      if (!slug) continue;
      if (!chosen.has(slug)) chosen.set(slug, cycle);
      break;
    }
  }
  if (chosen.size === 0) return [];

  const rows = await db
    .select(cardColumns)
    .from(contentItems)
    .where(and(inArray(contentItems.slug, [...chosen.keys()]), continuable));
  const cards = new Map(rows.map((r) => [r.slug, toCard(r)]));
  const saved = new Map(history.map((h) => [h.slug, h]));
  return [...chosen]
    .flatMap(([slug, cycle]) => {
      const card = cards.get(slug);
      if (!card) return [];
      const h = saved.get(slug);
      return [
        {
          ...card,
          durationSec: card.durationSec ?? h?.durationSec ?? null,
          positionSec: h && !h.completed ? h.positionSec : 0,
          collection: (cycle && cycles.get(cycle)) || null,
        },
      ];
    })
    .slice(0, limit);
}

export function createLibrary(db: Database, now: () => Date = () => new Date()) {
  /** Число опубликованных уроков и обложка первого; пустые плейлисты отбрасываются. */
  async function toCollectionCards(
    rows: Array<{
      id: string;
      slug: string;
      title: LocalizedText;
      isBook: boolean;
      coverAssetId: string | null;
    }>,
    /** Внутри транзакции — её соединение: второе из пула может не достаться никогда. */
    conn: Pick<Database, 'select'> = db,
  ): Promise<CollectionCard[]> {
    if (rows.length === 0) return [];

    const stats = await conn
      .select({
        collectionId: collectionItems.collectionId,
        total: count(),
        // последняя серия, вышедшая после появления плейлиста на сайте (иначе null)
        latest:
          sql<Date | null>`max(${contentItems.publishedAt}) FILTER (WHERE ${contentItems.publishedAt} > ${collections.createdAt})`.mapWith(
            (v: string | null) => (v === null ? null : new Date(v)),
          ),
        // обложка — у первого по порядку опубликованного урока
        first: sql<
          string | null
        >`(array_agg(${contentItems.source}::text || ':' || coalesce(${contentItems.externalId}, '') ORDER BY ${collectionItems.position}, ${contentItems.publishedAt}, ${contentItems.slug}))[1]`,
      })
      .from(collectionItems)
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
      .where(
        and(
          inArray(
            collectionItems.collectionId,
            rows.map((r) => r.id),
          ),
          visibleItem,
        ),
      )
      .groupBy(collectionItems.collectionId);
    const byId = new Map(stats.map((s) => [s.collectionId, s]));

    return rows
      .map((r) => {
        const s = byId.get(r.id);
        const [source = '', externalId = ''] = (s?.first ?? '').split(':');
        return {
          slug: r.slug,
          title: r.title,
          isBook: r.isBook,
          itemCount: s?.total ?? 0,
          cover: ownCover(r.coverAssetId) ?? coverFor({ source, externalId: externalId || null }),
          latestEpisodeAt: s?.latest ?? null,
        };
      })
      .filter((c) => c.itemCount > 0); // пустой плейлист слушателю не показываем
  }

  return {
    async sections(navKey = 'lectures'): Promise<Section[]> {
      return db
        .select({ key: sections.key, kind: sections.kind, label: sections.label })
        .from(sections)
        .where(and(eq(sections.navKey, navKey), eq(sections.visible, true)))
        .orderBy(asc(sections.position));
    },

    /** Плейлисты (или аудиосерии) раздела с числом уроков и обложкой первого урока. */
    async collections(sectionKey: string): Promise<CollectionCard[]> {
      const rows = await db
        .select({
          id: collections.id,
          slug: collections.slug,
          title: collections.title,
          isBook: collections.isBook,
          coverAssetId: collections.coverAssetId,
        })
        .from(collections)
        .innerJoin(sections, eq(sections.id, collections.sectionId))
        .where(and(eq(sections.key, sectionKey), eq(sections.visible, true), visibleCollection))
        .orderBy(asc(collections.position), asc(collections.slug));
      return toCollectionCards(rows);
    },

    /**
     * Материалы раздела по дате, новые сверху. loose — только те, что не входят
     * ни в один видимый слушателю плейлист или серию.
     */
    async items(
      sectionKey: string,
      { page, pageSize, loose = false }: { page: number; pageSize: number; loose?: boolean },
    ): Promise<{ items: ItemCard[]; total: number }> {
      const where = and(
        eq(sections.key, sectionKey),
        eq(sections.visible, true),
        visibleItem,
        loose
          ? notExists(
              db
                .select({ one: sql`1` })
                .from(collectionItems)
                .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
                .where(and(eq(collectionItems.contentItemId, contentItems.id), visibleCollection)),
            )
          : undefined,
      );
      const [rows, [totalRow]] = await Promise.all([
        db
          .select(cardColumns)
          .from(contentItems)
          .innerJoin(sections, eq(sections.id, contentItems.sectionId))
          .where(where)
          .orderBy(desc(contentItems.publishedAt), asc(contentItems.slug))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db
          .select({ n: count() })
          .from(contentItems)
          .innerJoin(sections, eq(sections.id, contentItems.sectionId))
          .where(where),
      ]);
      return { items: rows.map(toCard), total: totalRow?.n ?? 0 };
    },

    /** Плейлист с уроками по порядку. */
    async collection(slug: string): Promise<{
      id: string;
      slug: string;
      kind: string;
      title: LocalizedText;
      description: LocalizedText | null;
      isBook: boolean;
      cover: string | null;
      externalUrl: string | null;
      /** Раздел «Лекций», куда ведёт «назад». */
      section: SectionLink | null;
      updatedAt: Date;
      items: Array<ItemCard & { position: number }>;
      attachments: PublicAttachment[];
      /** Когда плейлист появился на сайте: вышедшее раньше — не «новые серии». */
      createdAt: Date;
    } | null> {
      const [row] = await db
        .select({
          id: collections.id,
          slug: collections.slug,
          kind: collections.kind,
          title: collections.title,
          description: collections.description,
          isBook: collections.isBook,
          coverAssetId: collections.coverAssetId,
          externalUrl: collections.externalUrl,
          updatedAt: collections.updatedAt,
          createdAt: collections.createdAt,
          section: { key: sections.key, label: sections.label },
        })
        .from(collections)
        .leftJoin(sections, eq(sections.id, collections.sectionId))
        .where(and(eq(collections.slug, slug), visibleCollection));
      if (!row) return null;
      const items = await db
        .select({ ...cardColumns, position: collectionItems.position })
        .from(collectionItems)
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .where(and(eq(collectionItems.collectionId, row.id), visibleItem))
        .orderBy(...inListOrder);
      const { id, coverAssetId, ...rest } = row;
      const cards = items.map((i) => ({ ...toCard(i), position: i.position }));
      return {
        ...rest,
        id,
        cover: ownCover(coverAssetId) ?? cards[0]?.cover ?? null,
        items: cards,
        attachments: await publicAttachments(db, { collectionId: id }),
      };
    },

    /**
     * Урок. Если он в нескольких плейлистах, берём указанный (?list=) или первый
     * по порядку плейлистов — от него считаются «предыдущий / следующий».
     */
    async lesson(slug: string, listSlug?: string): Promise<Lesson | null> {
      const [row] = await db
        .select({
          ...cardColumns,
          id: contentItems.id,
          description: contentItems.description,
          externalUrl: contentItems.externalUrl,
          embedUrl: contentItems.embedUrl,
          audioLink: contentItems.audioLink,
          bookChapter: contentItems.bookChapter,
          pageFrom: contentItems.pageFrom,
          pageTo: contentItems.pageTo,
          updatedAt: contentItems.updatedAt,
          section: { key: sections.key, label: sections.label },
        })
        .from(contentItems)
        .leftJoin(sections, eq(sections.id, contentItems.sectionId))
        .where(and(eq(contentItems.slug, slug), visibleItem));
      if (!row) return null;

      const memberships = await db
        .select({
          collectionId: collections.id,
          slug: collections.slug,
          kind: collections.kind,
          title: collections.title,
          position: collectionItems.position,
        })
        .from(collectionItems)
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .where(and(eq(collectionItems.contentItemId, row.id), visibleCollection))
        .orderBy(...membershipOrder);
      const membership = memberships.find((m) => m.slug === listSlug) ?? memberships[0];

      let collection: Lesson['collection'] = null;
      if (membership) {
        const siblings = await db
          .select(cardColumns)
          .from(collectionItems)
          .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
          .where(and(eq(collectionItems.collectionId, membership.collectionId), visibleItem))
          .orderBy(...inListOrder);
        const index = siblings.findIndex((s) => s.slug === row.slug);
        // два урока до открытого; у края списка окно сдвигается, а не укорачивается
        const offset = Math.max(0, Math.min(index - 2, siblings.length - AROUND));
        collection = {
          slug: membership.slug,
          kind: membership.kind,
          title: membership.title,
          position: index + 1,
          total: siblings.length,
          prev: siblings[index - 1] ?? null,
          next: siblings[index + 1] ?? null,
          around: { offset, items: siblings.slice(offset, offset + AROUND).map(toCard) },
          attachments: await publicAttachments(db, { collectionId: membership.collectionId }),
        };
      }

      const { id, embedUrl, audioLink, description, externalUrl, section, ...card } = row;
      return {
        ...toCard(card),
        id,
        description,
        externalUrl,
        section,
        // ссылку проверяет и CHECK в базе; здесь ещё раз — она попадёт в href у слушателя
        audioLink: audioLink ? (telegramPost(audioLink)?.url ?? null) : null,
        embed: embedFor({
          type: row.type,
          source: row.source,
          externalId: row.externalId,
          embedUrl,
        }),
        bookChapter: row.bookChapter,
        pageFrom: row.pageFrom,
        pageTo: row.pageTo,
        updatedAt: row.updatedAt,
        attachments: await publicAttachments(db, { lessonId: id }),
        collection,
      };
    },

    /**
     * Дописать к карточкам плейлист урока (видимый, первый по порядку — тот же, что
     * откроет страница урока): «01 - Введение» без него ни о чём не говорит.
     */
    async withCycles<T extends { slug: string }>(
      items: readonly T[],
    ): Promise<Array<T & { collection: { slug: string; title: LocalizedText } | null }>> {
      if (items.length === 0) return [];
      const rows = await db
        .select({ item: contentItems.slug, slug: collections.slug, title: collections.title })
        .from(collectionItems)
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .where(
          and(
            inArray(
              contentItems.slug,
              items.map((i) => i.slug),
            ),
            visibleCollection,
          ),
        )
        .orderBy(...membershipOrder);
      const first = new Map<string, { slug: string; title: LocalizedText }>();
      for (const { item, ...list } of rows) if (!first.has(item)) first.set(item, list);
      return items.map((i) => ({ ...i, collection: first.get(i.slug) ?? null }));
    },

    /** «Продолжить» у гостя: история на его устройстве (см. resumeFrom). */
    async resume(history: readonly Listened[], limit: number) {
      return resumeFrom(db, history, limit);
    },

    /**
     * «Что нового» на Главной (бывший ряд «Новые серии»): по одной последней
     * серии из каждого идущего цикла, вышедшей на сайте за последние `days`
     * дней, сначала самые свежие. Завершённый цикл сюда не попадает (ADR 0012).
     */
    async newEpisodes(
      limit: number,
      days: number,
    ): Promise<Array<ItemCard & { collection: { slug: string; title: LocalizedText } }>> {
      if (days <= 0 || limit <= 0) return [];
      const since = new Date(now().getTime() - days * 86400_000);
      const rows = await db
        .selectDistinctOn([collectionItems.collectionId], {
          ...cardColumns,
          collectionSlug: collections.slug,
          collectionTitle: collections.title,
        })
        .from(collectionItems)
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
        .where(
          and(
            visibleItem,
            visibleCollection,
            inArray(collections.kind, CYCLE_KINDS),
            // завершённый цикл в «Что нового» не попадает (решение владельца, ADR 0012)
            isNull(collections.finishedAt),
            sql`${contentItems.publishedAt} >= ${since}`,
            // вышла после появления плейлиста на сайте: перенесённое целиком — не «новые серии»
            sql`${contentItems.publishedAt} > ${collections.createdAt}`,
          ),
        )
        .orderBy(
          collectionItems.collectionId,
          desc(contentItems.publishedAt),
          asc(contentItems.slug),
        );
      // урок сразу в двух плейлистах — одна карточка (адрес урока уникален)
      const seen = new Set<string>();
      return rows
        .sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0))
        .filter((row) => !seen.has(row.slug) && seen.add(row.slug))
        .slice(0, limit)
        .map(({ collectionSlug, collectionTitle, ...row }) => ({
          ...toCard(row),
          collection: { slug: collectionSlug, title: collectionTitle },
        }));
    },

    /** Числа для Главной: только то, что слушатель может открыть. */
    async stats(): Promise<{ playlists: number; lectures: number; shorts: number }> {
      const [items] = await db
        .select({
          lectures: sql<number>`count(*) FILTER (WHERE ${contentItems.type} = 'lesson')::int`,
          shorts: sql<number>`count(*) FILTER (WHERE ${contentItems.type} = 'short')::int`,
        })
        .from(contentItems)
        .where(visibleItem);
      const [lists] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(collections)
        .where(and(eq(collections.kind, 'playlist'), visibleCollection));
      return {
        playlists: lists?.n ?? 0,
        lectures: items?.lectures ?? 0,
        shorts: items?.shorts ?? 0,
      };
    },

    /** Новое на сайте — для Главной. */
    async latest(limit: number): Promise<ItemCard[]> {
      const rows = await db
        .select(cardColumns)
        .from(contentItems)
        .where(and(visibleItem, eq(contentItems.type, 'lesson')))
        .orderBy(desc(contentItems.publishedAt), asc(contentItems.slug))
        .limit(limit);
      return rows.map(toCard);
    },

    /**
     * Готовый к прослушиванию файл урока. preview — для команды: черновики
     * тоже (проверить перед публикацией); иначе только опубликованное и видимое.
     */
    async audioFile(
      slug: string,
      opts: { preview?: boolean } = {},
    ): Promise<{ key: string; published: boolean; durationSec: number | null } | null> {
      const published = and(
        eq(contentItems.status, 'published'),
        isNull(contentItems.deletedAt),
        inVisibleSection(contentItems.sectionId),
      );
      const [row] = await db
        .select({
          key: mediaAssets.playbackKey,
          durationSec: mediaAssets.durationSec,
          published: sql<boolean>`coalesce(${published}, false)`,
        })
        .from(contentItems)
        .innerJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(
          and(
            eq(contentItems.slug, slug),
            eq(mediaAssets.status, 'ready'),
            opts.preview ? isNull(contentItems.deletedAt) : published,
          ),
        );
      return row?.key
        ? { key: row.key, published: row.published, durationSec: row.durationSec }
        : null;
    },

    /**
     * Файл материала (PDF, Word). Слушателю — только подтверждённый
     * преподавателем материал видимого урока или плейлиста. preview — для
     * команды: и неподтверждённый, и у черновика, но не у удалённого.
     */
    async attachmentFile(
      id: string,
      opts: { preview?: boolean } = {},
    ): Promise<{
      key: string;
      kind: 'pdf' | 'document';
      title: LocalizedText;
      published: boolean;
    } | null> {
      const published = sql<boolean>`coalesce(${attachments.verifiedAt} IS NOT NULL AND (
        (${attachments.contentItemId} IS NOT NULL AND ${visibleItem!})
        OR (${attachments.collectionId} IS NOT NULL AND ${visibleCollection!})), false)`;
      const alive = sql`((${attachments.contentItemId} IS NOT NULL AND ${contentItems.deletedAt} IS NULL)
        OR (${attachments.collectionId} IS NOT NULL AND ${collections.deletedAt} IS NULL))`;
      const [row] = await db
        .select({
          key: mediaAssets.storageKey,
          kind: mediaAssets.kind,
          title: attachments.title,
          published,
        })
        .from(attachments)
        .innerJoin(mediaAssets, eq(mediaAssets.id, attachments.mediaAssetId))
        .leftJoin(contentItems, eq(contentItems.id, attachments.contentItemId))
        .leftJoin(collections, eq(collections.id, attachments.collectionId))
        .where(
          and(
            eq(attachments.id, id),
            eq(mediaAssets.status, 'ready'),
            inArray(mediaAssets.kind, ['pdf', 'document']),
            opts.preview ? alive : published,
          ),
        );
      return row ? { ...row, kind: row.kind as 'pdf' | 'document' } : null;
    },

    /**
     * Поиск по урокам и плейлистам: каждое слово запроса должно найтись
     * (целиком или с опечаткой). Нормализация — та же SQL-функция, что у
     * индекса: палочка (I, l, 1), ё/е, регистр.
     */
    async search(
      query: string,
      opts: { page?: number; pageSize?: number } = {},
    ): Promise<{ collections: CollectionCard[]; items: ItemCard[]; total: number }> {
      const words = query
        .slice(0, 100)
        .split(/\s+/)
        .filter((w) => w.length >= 2)
        .slice(0, 6)
        .map((raw) => ({ raw, like: raw.replace(/[\\%_]/g, (c) => `\\${c}`) })); // % и _ — буквально
      if (words.length === 0) return { collections: [], items: [], total: 0 };
      const pageSize = Math.min(opts.pageSize ?? 20, 50);
      const page = Math.max(1, opts.page ?? 1);

      const match = (column: typeof contentItems.searchText | typeof collections.searchText) =>
        and(
          ...words.map(
            (w) =>
              sql`(${column} LIKE '%' || search_normalize(${w.like}) || '%' OR search_normalize(${w.raw}) <% ${column})`,
          ),
        );
      const rank = (column: typeof contentItems.searchText | typeof collections.searchText) =>
        // слово целиком — всегда 1, и считать похожесть не нужно: у частого слова
        // («урок») она съедала почти всё время поиска
        sql<number>`(${sql.join(
          words.map(
            (w) =>
              sql`CASE WHEN ' ' || ${column} || ' ' LIKE '% ' || search_normalize(${w.like}) || ' %' THEN 1 ELSE word_similarity(search_normalize(${w.raw}), ${column}) END`,
          ),
          sql` + `,
        )})`;

      return db.transaction(async (tx) => {
        // опечатка в одну букву в слове из 5–6 букв ещё находится
        await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.5', true)`);
        // защита от тяжёлых запросов: поиск не держит соединение дольше 3 с
        await tx.execute(sql`SET LOCAL statement_timeout = '3s'`);
        const where = and(match(contentItems.searchText), visibleItem);
        // по очереди: в транзакции одно соединение
        const [total] = await tx.select({ n: count() }).from(contentItems).where(where);
        const items = await tx
          .select(cardColumns)
          .from(contentItems)
          .where(where)
          .orderBy(
            desc(rank(contentItems.searchText)),
            desc(contentItems.publishedAt),
            asc(contentItems.slug), // даты часто совпадают: без этого страницы теряют уроки
          )
          .limit(pageSize)
          .offset((page - 1) * pageSize);
        const cols =
          page === 1
            ? await tx
                .select({
                  id: collections.id,
                  slug: collections.slug,
                  title: collections.title,
                  isBook: collections.isBook,
                  coverAssetId: collections.coverAssetId,
                })
                .from(collections)
                .where(and(match(collections.searchText), visibleCollection))
                .orderBy(desc(rank(collections.searchText)), asc(collections.slug))
                .limit(6)
            : [];
        return {
          collections: await toCollectionCards(cols, tx),
          items: items.map(toCard),
          total: total?.n ?? 0,
        };
      });
    },

    /**
     * Уроки со своим готовым аудиофайлом — для RSS подкаста. collectionSlug —
     * лента серии (null, если такой серии нет или в ней нет своего аудио);
     * без него — все аудиоуроки сайта.
     */
    async podcast(collectionSlug?: string): Promise<{
      collection: { slug: string; title: LocalizedText; description: LocalizedText | null } | null;
      items: Array<{
        slug: string;
        title: LocalizedText;
        description: LocalizedText | null;
        durationSec: number | null;
        publishedAt: Date | null;
        bytes: number;
      }>;
    } | null> {
      let collection: {
        id: string;
        slug: string;
        title: LocalizedText;
        description: LocalizedText | null;
      } | null = null;
      if (collectionSlug !== undefined) {
        const [row] = await db
          .select({
            id: collections.id,
            slug: collections.slug,
            title: collections.title,
            description: collections.description,
          })
          .from(collections)
          .where(and(eq(collections.slug, collectionSlug), visibleCollection));
        if (!row) return null;
        collection = row;
      }
      const base = db
        .select({
          slug: contentItems.slug,
          title: contentItems.title,
          description: contentItems.description,
          durationSec: sql<
            number | null
          >`coalesce(${mediaAssets.durationSec}, ${contentItems.durationSec})`,
          publishedAt: contentItems.publishedAt,
          bytes: mediaAssets.playbackBytes,
        })
        .from(contentItems)
        .innerJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId));
      const ready = and(
        visibleItem,
        eq(contentItems.format, 'audio'),
        eq(mediaAssets.status, 'ready'),
        sql`${mediaAssets.playbackBytes} > 0`,
      );
      const rows = collection
        ? await base
            .innerJoin(collectionItems, eq(collectionItems.contentItemId, contentItems.id))
            .where(and(ready, eq(collectionItems.collectionId, collection.id)))
            .orderBy(desc(contentItems.publishedAt))
            .limit(500)
        : await base.where(ready).orderBy(desc(contentItems.publishedAt)).limit(500);
      if (collection && rows.length === 0) return null; // плейлист видео — не подкаст
      return {
        collection: collection
          ? { slug: collection.slug, title: collection.title, description: collection.description }
          : null,
        items: rows.map((r) => ({ ...r, bytes: r.bytes ?? 0 })),
      };
    },

    /** Есть ли у серии лента подкаста (опубликованный урок со своим готовым аудио). */
    async hasPodcast(collectionSlug: string): Promise<boolean> {
      const [row] = await db
        .select({ one: sql<number>`1` })
        .from(collections)
        .innerJoin(collectionItems, eq(collectionItems.collectionId, collections.id))
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .innerJoin(mediaAssets, eq(mediaAssets.id, contentItems.mediaAssetId))
        .where(
          and(
            eq(collections.slug, collectionSlug),
            visibleCollection,
            visibleItem,
            eq(contentItems.format, 'audio'),
            eq(mediaAssets.status, 'ready'),
            sql`${mediaAssets.playbackBytes} > 0`,
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    /**
     * Обложка опубликованного урока с Rutube или VK — для прокси обложек.
     * Адрес проверяется ещё раз: в прокси попадают только серверы площадки.
     */
    async externalThumbnail(source: 'rutube' | 'vk', externalId: string): Promise<string | null> {
      if (!(source === 'rutube' ? RUTUBE_ID : VK_VIDEO_ID).test(externalId)) return null;
      const [row] = await db
        .select({ url: contentItems.thumbnailUrl })
        .from(contentItems)
        .where(
          and(
            eq(contentItems.source, source),
            eq(contentItems.externalId, externalId),
            visibleItem,
          ),
        )
        .limit(1);
      return allowedThumbnail(source, row?.url ?? null);
    },

    /** Есть ли опубликованный ролик YouTube с таким id — чтобы прокси обложек не был открытым. */
    async hasYoutubeVideo(videoId: string): Promise<boolean> {
      const [row] = await db
        .select({ n: count() })
        .from(contentItems)
        .where(
          and(
            eq(contentItems.source, 'youtube'),
            eq(contentItems.externalId, videoId),
            visibleItem,
          ),
        );
      return (row?.n ?? 0) > 0;
    },

    /** Для sitemap.xml. */
    async sitemap(): Promise<{
      lessons: Array<{ slug: string; updatedAt: Date }>;
      collections: Array<{ slug: string; updatedAt: Date }>;
    }> {
      const lessons = await db
        .select({ slug: contentItems.slug, updatedAt: contentItems.updatedAt })
        .from(contentItems)
        .where(visibleItem)
        .orderBy(asc(contentItems.slug));
      const cols = await db
        .select({ slug: collections.slug, updatedAt: collections.updatedAt })
        .from(collections)
        .where(visibleCollection)
        .orderBy(asc(collections.slug));
      return { lessons, collections: cols };
    },
  };
}

export type Library = ReturnType<typeof createLibrary>;
