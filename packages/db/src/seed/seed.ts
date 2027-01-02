import { and, eq, isNull, sql } from 'drizzle-orm';
import { readingOrder, telegramPost, type Locale } from '@it/shared';
import type { Database } from '../client';
import {
  auditLog,
  collectionItems,
  collections,
  contentItems,
  featureFlags,
  homeBlocks,
  navItems,
  sections,
  siteSettings,
  users,
} from '../schema';
import {
  DEFAULT_FEATURE_FLAGS,
  DEFAULT_HOME_BLOCKS,
  DEFAULT_NAV,
  DEFAULT_SECTIONS,
  DEFAULT_SETTINGS,
} from './defaults';
import { videoKinds } from './channel';
import type { SiteProfile } from './profile';
import { approxDateFromAge, parseDuration, slugify } from './text';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export type SeedReport = {
  playlists: number;
  playlistLessons: number;
  videos: number;
  shorts: number;
  /** Серии из Telegram, перенесённые в этот запуск (каждая переносится один раз). */
  audioSeries: number;
  /** Урокам из YouTube поставлена ссылка на их аудио в Telegram. */
  audioLinks: number;
  /** Создано аудиоуроков: аудио без пары в плейлисте. */
  audioLessons: number;
  /**
   * Серии, которые сид не тронул в этот запуск: их удалили, команда уже наполнила
   * их сама или их посты уже были в другой серии, перенесённой или пропущенной
   * (в данных сменилось начало серии). Пропуск записан в журнал, и серия больше
   * не переносится.
   */
  audioSeriesSkipped: number;
};

const EMPTY_REPORT: SeedReport = {
  playlists: 0,
  playlistLessons: 0,
  videos: 0,
  shorts: 0,
  audioSeries: 0,
  audioLinks: 0,
  audioLessons: 0,
  audioSeriesSkipped: 0,
};

/**
 * Начальное наполнение. Идемпотентно: повторный запуск ничего не дублирует
 * и не перезаписывает то, что уже изменили в конструкторе.
 */
export async function seed(db: Database, profile: SiteProfile): Promise<SeedReport> {
  return db.transaction(async (tx) => {
    await claimProfile(tx, profile.key);
    await seedConfig(tx, profile);
    const teacherId = await ensureTeacher(tx, profile.settings['site.locales'].default);
    if (!profile.channel) return { ...EMPTY_REPORT };
    return seedChannel(tx, profile.channel, teacherId);
  });
}

/** Одна база — один сайт: чужой профиль поверх заполненной базы не накладывается. */
async function claimProfile(tx: Tx, key: string): Promise<void> {
  await tx.insert(siteSettings).values({ key: 'site.profile', value: key }).onConflictDoNothing();
  const [row] = await tx
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, 'site.profile'));
  if (row?.value !== key) {
    throw new Error(`база уже заполнена профилем «${String(row?.value)}», а не «${key}»`);
  }
}

async function seedConfig(tx: Tx, profile: SiteProfile): Promise<void> {
  await tx
    .insert(navItems)
    .values(DEFAULT_NAV.map((n, i) => ({ ...n, position: i, isDefault: n.isDefault ?? false })))
    .onConflictDoNothing();
  await tx
    .insert(sections)
    .values(DEFAULT_SECTIONS.map((s, i) => ({ ...s, navKey: 'lectures', position: i })))
    .onConflictDoNothing();
  const [{ count } = { count: 0 }] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(homeBlocks);
  if (count === 0) {
    await tx.insert(homeBlocks).values(DEFAULT_HOME_BLOCKS.map((b, i) => ({ ...b, position: i })));
  }
  await tx
    .insert(featureFlags)
    .values(
      DEFAULT_FEATURE_FLAGS.map((f) => ({ ...f, enabled: profile.features[f.key] ?? f.enabled })),
    )
    .onConflictDoNothing();
  await tx
    .insert(siteSettings)
    .values(
      Object.entries({ ...DEFAULT_SETTINGS, ...profile.settings })
        .filter(([, value]) => value !== null) // «не задано» — это отсутствие строки
        .map(([key, value]) => ({ key, value })),
    )
    .onConflictDoNothing();
}

/**
 * Материалы канала — собственные ролики преподавателя, поэтому публикуются
 * от его имени. До первого входа преподавателя это учётная запись без способов
 * входа; вход выдаёт команда `pnpm owner:create`.
 */
async function ensureTeacher(tx: Tx, locale: Locale): Promise<string> {
  const [existing] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'teacher'), isNull(users.deletedAt)))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await tx
    .insert(users)
    .values({ displayName: 'Преподаватель', role: 'teacher', locale })
    .returning({ id: users.id });
  if (!created) throw new Error('failed to create teacher');
  return created.id;
}

async function sectionId(tx: Tx, key: string): Promise<string> {
  const [row] = await tx.select({ id: sections.id }).from(sections).where(eq(sections.key, key));
  if (!row) throw new Error(`section ${key} is missing`);
  return row.id;
}

async function seedChannel(
  tx: Tx,
  { data: channel, titleLocale, languages }: NonNullable<SiteProfile['channel']>,
  teacherId: string,
): Promise<SeedReport> {
  const collectedAt = new Date(`${channel.collected}T00:00:00Z`);
  const verified = { verifiedBy: teacherId, verifiedAt: collectedAt };
  const report: SeedReport = { ...EMPTY_REPORT };
  // Последовательно: в транзакции одно соединение, параллельные запросы в нём запрещены.
  const playlistsSection = await sectionId(tx, 'playlists');
  const videosSection = await sectionId(tx, 'videos');
  const shortsSection = await sectionId(tx, 'shorts');
  const audioSection = await sectionId(tx, 'audio');

  const upsertVideo = async (v: {
    videoId: string;
    title: string;
    type: 'lesson' | 'short';
    sectionId: string;
    durationSec: number | null;
    publishedAt: Date;
  }): Promise<string> => {
    const [row] = await tx
      .insert(contentItems)
      .values({
        type: v.type,
        format: 'video',
        sectionId: v.sectionId,
        slug: `${slugify(v.title)}-${v.videoId}`,
        title: { [titleLocale]: v.title },
        languages,
        status: 'published',
        publishedAt: v.publishedAt,
        durationSec: v.durationSec,
        source: 'youtube',
        externalId: v.videoId,
        externalUrl:
          v.type === 'short'
            ? `https://www.youtube.com/shorts/${v.videoId}`
            : `https://www.youtube.com/watch?v=${v.videoId}`,
        thumbnailUrl: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        ...verified,
      })
      .onConflictDoUpdate({
        target: [contentItems.source, contentItems.externalId],
        targetWhere: sql`${contentItems.externalId} IS NOT NULL`,
        set: { updatedAt: sql`${contentItems.updatedAt}` }, // не трогаем правки из кабинета
      })
      .returning({ id: contentItems.id });
    if (!row) throw new Error(`failed to upsert ${v.videoId}`);
    return row.id;
  };

  // Короткий ролик может одновременно лежать в плейлисте: это одна запись
  // типа short в разделе Shorts и элемент плейлиста.
  const { shortIds } = videoKinds(channel);
  const inPlaylists = new Set<string>();
  // Плейлисты и ролики YouTube переносятся один раз, в пустую базу: дальше их ведут
  // кабинет и синхронизация. Повторный запуск (каждое обновление сервера) не
  // возвращает убранные уроки и стёртые плейлисты. След прошлого переноса есть
  // всегда: от удалённого насовсем ролика в базе остаётся пустая запись.
  const [seeded] = await tx
    .select({ one: sql<number>`1` })
    .from(contentItems)
    .where(eq(contentItems.source, 'youtube'))
    .limit(1);
  for (const [index, playlist] of seeded ? [] : channel.playlists.entries()) {
    const [collection] = await tx
      .insert(collections)
      .values({
        kind: 'playlist',
        sectionId: playlistsSection,
        slug: slugify(playlist.title),
        title: { [titleLocale]: playlist.title },
        externalSource: 'youtube',
        externalId: playlist.id,
        externalUrl: `https://www.youtube.com/playlist?list=${playlist.id}`,
        position: index,
        status: 'published',
      })
      .onConflictDoUpdate({
        target: [collections.externalSource, collections.externalId],
        targetWhere: sql`${collections.externalId} IS NOT NULL`,
        set: { updatedAt: sql`${collections.updatedAt}` },
      })
      .returning({ id: collections.id });
    if (!collection) throw new Error(`failed to upsert playlist ${playlist.id}`);
    report.playlists += 1;

    // на сайте серии идут от первой к последней, даже если на YouTube «новые сверху»
    for (const [position, video] of readingOrder(playlist.videos).entries()) {
      inPlaylists.add(video.id);
      const isShort = shortIds.has(video.id);
      const itemId = await upsertVideo({
        videoId: video.id,
        title: video.title,
        type: isShort ? 'short' : 'lesson',
        sectionId: isShort ? shortsSection : playlistsSection,
        durationSec: parseDuration(video.duration),
        publishedAt: collectedAt,
      });
      await tx
        .insert(collectionItems)
        .values({ collectionId: collection.id, contentItemId: itemId, position })
        .onConflictDoNothing();
      report.playlistLessons += 1;
    }
  }

  // «Видео» — только ролики вне плейлистов, без дублей.
  for (const [videoId, title, duration, age] of seeded ? [] : channel.videos) {
    if (inPlaylists.has(videoId)) continue;
    await upsertVideo({
      videoId,
      title,
      type: 'lesson',
      sectionId: videosSection,
      durationSec: parseDuration(duration),
      publishedAt: approxDateFromAge(age, collectedAt),
    });
    report.videos += 1;
  }

  for (const [videoId, title] of seeded ? [] : channel.shorts) {
    if (inPlaylists.has(videoId)) continue;
    await upsertVideo({
      videoId,
      title,
      type: 'short',
      sectionId: shortsSection,
      durationSec: null,
      publishedAt: collectedAt,
    });
  }
  report.shorts = seeded ? 0 : shortIds.size;

  // Аудиосерии из Telegram (ADR 0016). Видео и аудио одной лекции — один урок:
  // аудио серии, у которой есть плейлист YouTube, становится вкладкой «Аудио»
  // его уроков, и тот же урок лежит в аудиосерии. Аудио без пары — свой
  // аудиоурок серии. Слушают по ссылке на пост: файлы в канале.
  //
  // Каждую серию канала сид переносит один раз и пишет об этом в журнал
  // (telegram.import): дальше серию ведёт кабинет. Повторный запуск не
  // возвращает убранные уроки и ссылки, удалённую серию и не смешивает аудио
  // с серией, которую команда наполнила сама.
  /** Уроки, у которых ссылку на аудио уже ставили или убирали: их ссылку сид не трогает. */
  const audioEdited = new Set(
    (
      await tx
        .selectDistinct({ id: auditLog.entityId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entity, 'content_item'),
            eq(auditLog.action, 'content.edit'),
            sql`${auditLog.after}->'fields' @> '["audio"]'::jsonb`,
          ),
        )
    ).map((r) => r.id),
  );
  for (const [index, series] of channel.telegram_audio.series.entries()) {
    const start = telegramPost(series.start)!; // проверено при чтении данных
    const [done] = await tx
      .select({ one: sql<number>`1` })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'telegram_series'),
          eq(auditLog.action, 'telegram.import'),
          eq(auditLog.entityId, start.url),
        ),
      )
      .limit(1);
    if (done) continue;
    // постов в данных нет: переносить нечего. Черновик серии не заводим, чтобы
    // команде нечего было удалить до переноса; перенесём, когда посты появятся.
    if (series.posts.length === 0) continue;

    /** Посты серии: по ним следующие запуски узнают, что эти посты сид уже видел. */
    const posts = series.posts.map((p) => `https://t.me/${start.channel}/${p.post}`);
    /** Запись в журнал: серия перенесена или пропущена — больше её сид не трогает. */
    const mark = (after: Record<string, unknown>) =>
      tx.insert(auditLog).values({
        actorId: null,
        action: 'telegram.import',
        entity: 'telegram_series',
        entityId: start.url,
        after: { posts, ...after },
      });

    // Посты серии уже были в другой серии, которую сид перенёс или пропустил: в
    // данных сменилось её начало (добавили более ранний пост) или серию разбили.
    // Вторую копию не заводим, даже если ту серию потом опустошили или стёрли:
    // журнал помнит посты, а ссылки, которые команда ставила сама, не в счёт.
    const [overlap] = await tx
      .select({ series: auditLog.entityId })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'telegram_series'),
          eq(auditLog.action, 'telegram.import'),
          sql`${auditLog.after} -> 'posts' ?| array[${sql.join(
            posts.map((post) => sql`${post}`),
            sql`, `,
          )}]::text[]`,
        ),
      )
      .limit(1);
    if (overlap) {
      await mark({ skipped: 'overlap', overlaps: overlap.series });
      report.audioSeriesSkipped += 1;
      continue;
    }

    const [collection] = await tx
      .insert(collections)
      .values({
        kind: 'audio_series',
        sectionId: audioSection,
        slug: `${slugify(series.title)}-tg${start.post}`,
        title: { [titleLocale]: series.title },
        externalSource: 'telegram',
        externalId: String(start.post),
        externalUrl: series.start,
        position: index,
        status: 'draft', // откроется, когда в ней появятся уроки
      })
      .onConflictDoUpdate({
        target: [collections.externalSource, collections.externalId],
        targetWhere: sql`${collections.externalId} IS NOT NULL`,
        set: { updatedAt: sql`${collections.updatedAt}` },
      })
      .returning({
        id: collections.id,
        status: collections.status,
        deletedAt: collections.deletedAt,
      });
    if (!collection) throw new Error(`failed to upsert audio series ${series.start}`);
    const [filled] = await tx
      .select({ one: sql<number>`1` })
      .from(collectionItems)
      .where(eq(collectionItems.collectionId, collection.id))
      .limit(1);
    // серию удалили или наполнили в кабинете: это решение команды, и оно не
    // пересматривается, даже когда очистка корзины удалит серию насовсем
    if (collection.deletedAt || filled) {
      await mark({
        collectionId: collection.id,
        skipped: collection.deletedAt ? 'deleted' : 'filled',
      });
      report.audioSeriesSkipped += 1;
      continue;
    }

    let attached = 0;
    let links = 0;
    const createdLessons: string[] = [];
    for (const post of series.posts) {
      const link = `https://t.me/${start.channel}/${post.post}`;
      let itemId: string;
      if (post.video) {
        const [lesson] = await tx
          .select({
            id: contentItems.id,
            type: contentItems.type,
            status: contentItems.status,
            audioLink: contentItems.audioLink,
            deletedAt: contentItems.deletedAt,
          })
          .from(contentItems)
          .where(and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, post.video)))
          .for('update'); // пока сид ставит ссылку, урок не правят в кабинете
        // урок удалили или ролик стал Shorts — аудио этой лекции не переносим
        if (!lesson || lesson.deletedAt || lesson.type !== 'lesson') continue;
        itemId = lesson.id;
        if (lesson.audioLink === null && !audioEdited.has(lesson.id)) {
          const [changed] = await tx
            .update(contentItems)
            .set({
              audioLink: link,
              // у опубликованного урока это новая публикация: её подтверждает
              // преподаватель, время подтверждения строго позже прошлого (правило 0006)
              ...(lesson.status === 'published'
                ? {
                    verifiedBy: teacherId,
                    verifiedAt: sql`greatest(now(), ${contentItems.verifiedAt} + interval '1 millisecond')`,
                  }
                : {}),
            })
            .where(and(eq(contentItems.id, lesson.id), isNull(contentItems.audioLink)))
            .returning({ id: contentItems.id });
          if (!changed) throw new Error(`audio link of ${lesson.id} changed during seeding`);
          await tx.insert(auditLog).values({
            actorId: null,
            action: 'content.edit',
            entity: 'content_item',
            entityId: lesson.id,
            before: { audioLink: null },
            after: { fields: ['audio'], audioLink: link, source: 'seed' },
          });
          links += 1;
        }
      } else {
        const externalId = `${start.channel}/${post.post}`;
        const [created] = await tx
          .insert(contentItems)
          .values({
            type: 'lesson',
            format: 'audio',
            sectionId: audioSection,
            slug: `${slugify(post.title)}-tg${post.post}`,
            title: { [titleLocale]: post.title },
            languages,
            status: 'published',
            publishedAt: new Date(post.date),
            source: 'telegram',
            externalId,
            externalUrl: link,
            audioLink: link,
            ...verified,
          })
          .onConflictDoNothing({
            target: [contentItems.source, contentItems.externalId],
            where: sql`${contentItems.externalId} IS NOT NULL`,
          })
          .returning({ id: contentItems.id });
        if (created) {
          itemId = created.id;
          createdLessons.push(created.id);
        } else {
          // урок этого поста уже есть: удалённый (после очистки остаётся запись) не возвращаем
          const [own] = await tx
            .select({ id: contentItems.id, deletedAt: contentItems.deletedAt })
            .from(contentItems)
            .where(
              and(eq(contentItems.source, 'telegram'), eq(contentItems.externalId, externalId)),
            );
          if (!own || own.deletedAt) continue;
          itemId = own.id;
        }
      }
      await tx
        .insert(collectionItems)
        .values({ collectionId: collection.id, contentItemId: itemId, position: post.n - 1 })
        .onConflictDoNothing();
      attached += 1;
    }

    // серия из прошлого сида была пустым черновиком: с уроками её видно слушателям
    const opened = attached > 0 && collection.status === 'draft';
    if (opened) {
      await tx
        .update(collections)
        .set({ status: 'published' })
        .where(eq(collections.id, collection.id));
    }
    // созданные уроки и открытие серии — в журнале, как у правок в кабинете
    await mark({
      collectionId: collection.id,
      attached,
      links,
      lessons: createdLessons.length,
      createdLessons,
      opened,
    });
    report.audioSeries += 1;
    report.audioLinks += links;
    report.audioLessons += createdLessons.length;
  }

  return report;
}
