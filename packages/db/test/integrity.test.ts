import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, asc, eq, sql } from 'drizzle-orm';
import { telegramPost } from '@it/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import {
  attachments,
  auditLog,
  chapters,
  collectionItems,
  collections,
  contentItems,
  homeBlocks,
  importLog,
  importRules,
  mediaAssets,
  navItems,
  sections,
  users,
} from '../src/schema';
import { videoKinds, type ChannelData } from '../src/seed/channel';
import { loadProfile, type SiteProfile } from '../src/seed/profile';
import { seed } from '../src/seed/seed';
import { startTestDb } from './setup-db';

/** Вымышленный канал: плейлисты, Shorts и аудиосерии с парами и без (ADR 0016). */
const PROFILES = fileURLToPath(new URL('./fixtures/profiles', import.meta.url));

let db: Database;
let stop: () => Promise<void>;
let profile: SiteProfile;
let channel: ChannelData;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  profile = await loadProfile('kanal', PROFILES);
  channel = profile.channel!.data;
});
afterAll(async () => stop?.());

/** Ожидает ошибку Postgres и возвращает её код и сообщение. */
async function pgError(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message: string } }).cause;
    return cause ?? { message: String(error) };
  }
  throw new Error('expected a database error');
}

async function createUser(role: 'teacher' | 'admin' | 'editor' | 'listener'): Promise<string> {
  const [row] = await db.insert(users).values({ role }).returning({ id: users.id });
  return row!.id;
}

const lesson = (slug: string) => ({
  type: 'lesson' as const,
  format: 'audio' as const,
  slug,
  title: { ru: 'Урок' },
});

describe('сиды из данных канала', () => {
  it('создают плейлисты, уроки, видео вне плейлистов, Shorts и аудиосерии', async () => {
    const report = await seed(db, profile);
    const playlistIds = channel.playlists.flatMap((p) => p.videos.map((v) => v.id));
    const allIds = new Set([
      ...playlistIds,
      ...channel.videos.map(([id]) => id),
      ...channel.shorts.map(([id]) => id),
    ]);
    expect(report.playlists).toBe(channel.playlists.length);
    expect(report.playlistLessons).toBe(playlistIds.length);
    expect(report.shorts).toBeGreaterThanOrEqual(channel.shorts.length);
    expect(report.audioSeries).toBe(channel.telegram_audio.series.length);
    expect(report.videos).toBeLessThanOrEqual(channel.videos.length);
    const posts = channel.telegram_audio.series.flatMap((s) => s.posts);
    expect(report.audioLinks).toBe(posts.filter((p) => p.video).length);
    expect(report.audioLessons).toBe(posts.filter((p) => !p.video).length);
    expect(report.audioSeriesSkipped).toBe(0);

    // аудио без пары в плейлисте — свой урок; аудио с парой — вкладка урока из YouTube
    const [{ count: items } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(contentItems);
    expect(items).toBe(allIds.size + report.audioLessons);

    const [{ count: shorts } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(contentItems)
      .where(eq(contentItems.type, 'short'));
    expect(shorts).toBe(report.shorts);
  });

  it('повторный запуск не возвращает убранный урок и стёртый плейлист', async () => {
    const lists = await db
      .select({ id: collections.id, item: collectionItems.contentItemId })
      .from(collections)
      .innerJoin(collectionItems, eq(collectionItems.collectionId, collections.id))
      .where(eq(collections.externalSource, 'youtube'));
    const removed = lists[0]!;
    const erased = lists.find((l) => l.id !== removed.id)!;
    const undo = new Error('undo');
    await expect(
      db.transaction(async (tx) => {
        await tx
          .delete(collectionItems)
          .where(
            and(
              eq(collectionItems.collectionId, removed.id),
              eq(collectionItems.contentItemId, removed.item),
            ),
          );
        await tx.delete(collections).where(eq(collections.id, erased.id));
        const count = () =>
          tx.execute(
            sql`SELECT (SELECT count(*) FROM collections)::int AS c, (SELECT count(*) FROM collection_items)::int AS i, (SELECT count(*) FROM content_items)::int AS l`,
          );
        const before = (await count()).rows;
        const report = await seed(tx as unknown as typeof db, profile);
        expect(report).toMatchObject({ playlists: 0, playlistLessons: 0, videos: 0, shorts: 0 });
        expect((await count()).rows).toEqual(before);
        throw undo;
      }),
    ).rejects.toBe(undo);
  });

  it('серии в плейлистах идут от первой к последней, даже если на YouTube «новые сверху»', async () => {
    // «Сыра: начало» на канале идёт 5, 4, 3, 2, 1
    const rows = await db
      .select({ title: contentItems.title, position: collectionItems.position })
      .from(collectionItems)
      .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(eq(collections.externalId, 'PLkanal2'))
      .orderBy(collectionItems.position);
    const numbers = rows.map((r) => Number(/^\s*(\d+)/.exec(Object.values(r.title)[0] ?? '')?.[1]));
    expect(numbers).toEqual([1, 2, 3, 4, 5]);
  });

  it('аудио из Telegram: у урока из плейлиста — ссылка на пост, без пары — свой аудиоурок', async () => {
    const all = channel.telegram_audio.series;
    expect(all.length).toBeGreaterThan(0);
    // ссылка на пост — из адреса первого поста серии: имя канала в данных профиля
    const linkOf = (series: (typeof all)[number], post: number) =>
      `https://t.me/${telegramPost(series.start)!.channel}/${post}`;
    const paired = all.find((s) => s.playlist && s.posts.every((p) => p.video))!;
    const lonely = all.find((s) => s.posts.length > 0 && s.posts.every((p) => !p.video))!;

    for (const post of paired.posts) {
      const [row] = await db
        .select({
          audioLink: contentItems.audioLink,
          format: contentItems.format,
          status: contentItems.status,
        })
        .from(contentItems)
        .where(and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, post.video!)));
      expect(row, `${paired.title} ${post.n}`).toEqual({
        audioLink: linkOf(paired, post.post),
        format: 'video',
        status: 'published',
      });
    }
    const [first] = lonely.posts;
    const [own] = await db
      .select()
      .from(contentItems)
      .where(eq(contentItems.audioLink, linkOf(lonely, first!.post)));
    expect(own).toMatchObject({
      type: 'lesson',
      format: 'audio',
      source: 'telegram',
      status: 'published',
      externalUrl: linkOf(lonely, first!.post),
      publishedAt: new Date(first!.date),
    });
    expect(Object.values(own!.title)).toEqual([first!.title]);

    // аудиосерия открыта и идёт по номерам; урок из YouTube лежит и в плейлисте
    for (const series of [paired, lonely]) {
      const rows = await db
        .select({
          status: collections.status,
          link: contentItems.audioLink,
          position: collectionItems.position,
        })
        .from(collections)
        .innerJoin(collectionItems, eq(collectionItems.collectionId, collections.id))
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .where(and(eq(collections.kind, 'audio_series'), eq(collections.externalUrl, series.start)))
        .orderBy(collectionItems.position);
      expect(rows.map((r) => r.link)).toEqual(series.posts.map((p) => linkOf(series, p.post)));
      expect(new Set(rows.map((r) => r.status))).toEqual(new Set(['published']));
    }
    const homes = await db
      .select({ kind: collections.kind })
      .from(collectionItems)
      .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(eq(contentItems.externalId, paired.posts[0]!.video!));
    expect(homes.map((h) => h.kind).sort()).toEqual(['audio_series', 'playlist']);

    // в журнале: каждая серия перенесена один раз, каждая ссылка — правка урока от сида
    const imports = await db
      .select({ entityId: auditLog.entityId, actorId: auditLog.actorId })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'telegram.import'), eq(auditLog.entity, 'telegram_series')));
    expect(imports.map((i) => i.entityId).sort()).toEqual(
      all.map((series) => telegramPost(series.start)!.url).sort(),
    );
    expect(new Set(imports.map((i) => i.actorId))).toEqual(new Set([null]));
    const [{ edits } = { edits: 0 }] = await db
      .select({ edits: sql<number>`count(*)::int` })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'content.edit'),
          sql`${auditLog.after}->>'source' = 'seed'`,
          sql`${auditLog.after}->'fields' @> '["audio"]'::jsonb`,
        ),
      );
    expect(edits).toBe(all.flatMap((series) => series.posts).filter((p) => p.video).length);
  });

  it('повторный запуск не трогает перенесённую серию: убранную ссылку и убранный из серии урок', async () => {
    const all = channel.telegram_audio.series;
    const paired = all.find((s) => s.posts.some((p) => p.video))!;
    const lonely = all.find((s) => s.posts.some((p) => !p.video))!;
    const video = paired.posts.find((p) => p.video)!.video!;
    const own = lonely.posts.find((p) => !p.video)!;
    const [teacher] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'teacher'))
      .limit(1);
    const where = and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, video));
    // преподаватель убрал ссылку (пара оказалась неверной) — с новым подтверждением
    await db
      .update(contentItems)
      .set({
        audioLink: null,
        verifiedBy: teacher!.id,
        verifiedAt: sql`now() + interval '1 second'`,
      })
      .where(where);
    // а аудиоурок убрали из серии
    const ownLink = `https://t.me/${telegramPost(lonely.start)!.channel}/${own.post}`;
    const [ownRow] = await db
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(eq(contentItems.audioLink, ownLink));
    await db.delete(collectionItems).where(eq(collectionItems.contentItemId, ownRow!.id));

    const report = await seed(db, profile);
    expect(report).toMatchObject({
      audioSeries: 0,
      audioLinks: 0,
      audioLessons: 0,
      audioSeriesSkipped: 0,
    });
    const [after] = await db
      .select({ audioLink: contentItems.audioLink })
      .from(contentItems)
      .where(where);
    expect(after!.audioLink).toBeNull();
    const back = await db
      .select({ id: collectionItems.collectionId })
      .from(collectionItems)
      .where(eq(collectionItems.contentItemId, ownRow!.id));
    expect(back).toEqual([]);
  });

  describe('новые серии в данных канала', () => {
    // уроки из плейлистов (как их видит сид, без Shorts), у которых в данных нет пары в Telegram
    const freeVideos = () => {
      const paired = new Set(
        channel.telegram_audio.series.flatMap((s) => s.posts.flatMap((p) => p.video ?? [])),
      );
      const { lessonIds } = videoKinds(channel);
      return [
        ...new Set(
          channel.playlists.flatMap((p) =>
            p.videos.map((v) => v.id).filter((id) => lessonIds.has(id) && !paired.has(id)),
          ),
        ),
      ];
    };
    let nextPost = 900_000;
    type Series = ChannelData['telegram_audio']['series'][number];
    const synthetic = (title: string, posts: Array<{ video?: string }>): Series => ({
      title,
      start: `https://t.me/lectures_channel/${nextPost}`,
      posts: posts.map((p, i) => ({
        post: nextPost++,
        n: i + 1,
        title: `${title}: ${i + 1}`,
        date: `2024-01-0${i + 1}T10:00:00+03:00`,
        ...(p.video ? { video: p.video } : {}),
      })),
    });
    const withSeries = (...series: Series[]): SiteProfile => ({
      ...profile,
      channel: {
        ...profile.channel!,
        data: { ...channel, telegram_audio: { ...channel.telegram_audio, series } },
      },
    });
    /** Серия, которую создал прошлый сид или команда: черновик раздела «Аудио». */
    const existing = async (series: Series, extra: { deletedAt?: Date } = {}) => {
      const [audio] = await db
        .select({ id: sections.id })
        .from(sections)
        .where(eq(sections.key, 'audio'));
      const post = telegramPost(series.start)!.post;
      const [row] = await db
        .insert(collections)
        .values({
          kind: 'audio_series',
          sectionId: audio!.id,
          slug: `seriya-tg${post}`,
          title: { ru: series.title },
          externalSource: 'telegram',
          externalId: String(post),
          externalUrl: series.start,
          status: 'draft',
          ...extra,
        })
        .returning({ id: collections.id });
      return row!.id;
    };
    const itemsOf = async (collectionId: string) =>
      db
        .select({ id: contentItems.id, link: contentItems.audioLink, source: contentItems.source })
        .from(collectionItems)
        .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
        .where(eq(collectionItems.collectionId, collectionId))
        .orderBy(collectionItems.position);
    const linkOfVideo = async (video: string) =>
      (
        await db
          .select({ link: contentItems.audioLink })
          .from(contentItems)
          .where(and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, video)))
      )[0]?.link;
    const imported = async (series: Series) =>
      (
        await db
          .select({ n: sql<number>`count(*)::int` })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, 'telegram.import'),
              eq(auditLog.entityId, telegramPost(series.start)!.url),
            ),
          )
      )[0]?.n;
    /** Та же серия, но в данные добавили более ранний пост: теперь она начинается с него. */
    const withEarlierPost = (series: Series, earlier: number): Series => ({
      title: series.title,
      start: `https://t.me/lectures_channel/${earlier}`,
      posts: [
        { post: earlier, n: 1, title: 'Вступление', date: '2023-12-31T10:00:00+03:00' },
        ...series.posts.map((p) => ({ ...p, n: p.n + 1 })),
      ],
    });
    const seriesId = async (series: Series) =>
      (
        await db
          .select({ id: collections.id })
          .from(collections)
          .where(eq(collections.externalUrl, series.start))
      )[0]?.id;
    const lessonCount = async () =>
      (await db.select({ n: sql<number>`count(*)::int` }).from(contentItems))[0]?.n;
    const postLinks = (series: Series) =>
      series.posts.map((p) => `https://t.me/lectures_channel/${p.post}`);
    /** Что сид записал в журнал о серии: перенёс или почему пропустил. */
    const marker = async (series: Series) =>
      (
        await db
          .select({ after: auditLog.after })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, 'telegram.import'),
              eq(auditLog.entityId, telegramPost(series.start)!.url),
            ),
          )
      )[0]?.after as Record<string, unknown> | undefined;

    it('пустая серия-черновик из прошлого сида наполняется и открывается — один раз', async () => {
      const [video] = freeVideos();
      const series = synthetic('Новая серия', [{ video: video! }, {}]);
      const id = await existing(series);

      const report = await seed(db, withSeries(series));
      expect(report).toMatchObject({
        audioSeries: 1,
        audioLinks: 1,
        audioLessons: 1,
        audioSeriesSkipped: 0,
      });
      const [col] = await db
        .select({ status: collections.status })
        .from(collections)
        .where(eq(collections.id, id));
      expect(col!.status).toBe('published');
      const rows = await itemsOf(id);
      expect(rows.map((r) => r.link)).toEqual(
        series.posts.map((p) => `https://t.me/lectures_channel/${p.post}`),
      );
      expect(rows.map((r) => r.source)).toEqual(['youtube', 'telegram']);
      expect(await imported(series)).toBe(1);
      // в журнале — что создано и что серию открыл сид
      expect(await marker(series)).toMatchObject({
        collectionId: id,
        posts: postLinks(series),
        attached: 2,
        links: 1,
        lessons: 1,
        createdLessons: [rows[1]!.id],
        opened: true,
      });

      // команда убрала из серии все уроки — повторный сид её не наполняет заново
      await db.delete(collectionItems).where(eq(collectionItems.collectionId, id));
      const again = await seed(db, withSeries(series));
      expect(again).toMatchObject({
        audioSeries: 0,
        audioLinks: 0,
        audioLessons: 0,
        audioSeriesSkipped: 0,
      });
      expect(await itemsOf(id)).toEqual([]);
      expect(await imported(series)).toBe(1);
    });

    it('серию, которую команда уже наполнила сама, сид не трогает', async () => {
      const [, video] = freeVideos();
      const series = synthetic('Серия команды', [{ video: video! }, {}]);
      const id = await existing(series);
      const [upload] = await db
        .insert(contentItems)
        .values(lesson('svoya-zagruzka-v-serii'))
        .returning({ id: contentItems.id });
      await db
        .insert(collectionItems)
        .values({ collectionId: id, contentItemId: upload!.id, position: 0 });

      const report = await seed(db, withSeries(series));
      expect(report).toMatchObject({
        audioSeries: 0,
        audioLinks: 0,
        audioLessons: 0,
        audioSeriesSkipped: 1,
      });
      expect((await itemsOf(id)).map((r) => r.id)).toEqual([upload!.id]);
      const [col] = await db
        .select({ status: collections.status })
        .from(collections)
        .where(eq(collections.id, id));
      expect(col!.status).toBe('draft');
      expect(await linkOfVideo(video!)).toBeNull();
      // пропуск тоже записан: решение команды не пересматривается
      expect(await marker(series)).toMatchObject({
        collectionId: id,
        posts: postLinks(series),
        skipped: 'filled',
      });

      // потом команда убрала свой урок — серия всё равно остаётся её
      await db.delete(collectionItems).where(eq(collectionItems.collectionId, id));
      const again = await seed(db, withSeries(series));
      expect(again).toMatchObject({ audioSeries: 0, audioLinks: 0, audioSeriesSkipped: 0 });
      expect(await itemsOf(id)).toEqual([]);
      expect(await linkOfVideo(video!)).toBeNull();
      expect(await imported(series)).toBe(1);
    });

    it('удалённую серию сид не наполняет и не открывает', async () => {
      const [, , video] = freeVideos();
      const series = synthetic('Удалённая серия', [{ video: video! }]);
      const id = await existing(series, { deletedAt: new Date() });

      const report = await seed(db, withSeries(series));
      expect(report).toMatchObject({ audioSeries: 0, audioLinks: 0, audioSeriesSkipped: 1 });
      expect(await itemsOf(id)).toEqual([]);
      expect(await linkOfVideo(video!)).toBeNull();
      expect(await marker(series)).toMatchObject({ collectionId: id, skipped: 'deleted' });

      // через 30 дней очистка корзины удаляет серию насовсем — сид её не возвращает
      await db.delete(collections).where(eq(collections.id, id));
      const again = await seed(db, withSeries(series));
      expect(again).toMatchObject({ audioSeries: 0, audioLinks: 0, audioSeriesSkipped: 0 });
      const back = await db
        .select({ id: collections.id })
        .from(collections)
        .where(eq(collections.externalUrl, series.start));
      expect(back).toEqual([]);
      expect(await linkOfVideo(video!)).toBeNull();
    });

    it('если в данных сменилось начало уже перенесённой серии, второй копии нет', async () => {
      const [, , , , , video] = freeVideos();
      const earlier = nextPost++; // свободный номер перед серией: сюда «добавят» пост
      const series = synthetic('Серия до правки', [{ video: video! }, {}]);
      await seed(db, withSeries(series));
      const [first] = await db
        .select({ id: collections.id })
        .from(collections)
        .where(eq(collections.externalUrl, series.start));
      const before = await itemsOf(first!.id);
      expect(before).toHaveLength(2);

      const corrected = withEarlierPost(series, earlier);
      const report = await seed(db, withSeries(corrected));
      expect(report).toMatchObject({ audioSeries: 0, audioLessons: 0, audioSeriesSkipped: 1 });
      const copies = await db
        .select({ id: collections.id })
        .from(collections)
        .where(eq(collections.externalUrl, corrected.start));
      expect(copies).toEqual([]);
      expect(await itemsOf(first!.id)).toEqual(before);
      expect(await marker(corrected)).toMatchObject({
        posts: postLinks(corrected),
        skipped: 'overlap',
        overlaps: telegramPost(series.start)!.url,
      });
    });

    it('…и когда ту серию опустошили, удалили насовсем или её пропустили как серию команды', async () => {
      const [, , , , , , emptiedVideo, purgedVideo, teamVideo] = freeVideos();
      // из перенесённой серии команда убрала все уроки
      const earlierA = nextPost++;
      const emptied = synthetic('Опустошённая серия', [{ video: emptiedVideo! }, {}]);
      // перенесённую серию удалили, а через 30 дней очистка корзины стёрла её насовсем
      const earlierB = nextPost++;
      const purged = synthetic('Стёртая серия', [{ video: purgedVideo! }, {}]);
      await seed(db, withSeries(emptied, purged));
      await db
        .delete(collectionItems)
        .where(eq(collectionItems.collectionId, (await seriesId(emptied))!));
      await db.delete(collections).where(eq(collections.id, (await seriesId(purged))!));
      // серию команда наполнила сама — сид её пропустил
      const earlierF = nextPost++;
      const team = synthetic('Своя серия команды', [{ video: teamVideo! }, {}]);
      const teamId = await existing(team);
      const [upload] = await db
        .insert(contentItems)
        .values(lesson('svoya-zagruzka-do-pravki-dannykh'))
        .returning({ id: contentItems.id });
      await db
        .insert(collectionItems)
        .values({ collectionId: teamId, contentItemId: upload!.id, position: 0 });
      expect(await seed(db, withSeries(team))).toMatchObject({ audioSeriesSkipped: 1 });

      const lessons = await lessonCount();
      const changed = [
        withEarlierPost(emptied, earlierA),
        withEarlierPost(purged, earlierB),
        withEarlierPost(team, earlierF),
      ];
      const report = await seed(db, withSeries(...changed));
      expect(report).toMatchObject({
        audioSeries: 0,
        audioLinks: 0,
        audioLessons: 0,
        audioSeriesSkipped: 3,
      });
      for (const [i, old] of [emptied, purged, team].entries()) {
        expect(await seriesId(changed[i]!)).toBeUndefined();
        expect(await marker(changed[i]!)).toMatchObject({
          skipped: 'overlap',
          overlaps: telegramPost(old.start)!.url,
        });
      }
      expect(await lessonCount()).toBe(lessons);
      expect(await itemsOf(teamId)).toEqual([expect.objectContaining({ id: upload!.id })]);
      expect(await linkOfVideo(teamVideo!)).toBeNull();
    });

    it('ссылка, которую команда сама поставила на пост ещё не перенесённой серии, не мешает её перенести', async () => {
      const host = synthetic('Серия с правкой ссылки', [{}]);
      await seed(db, withSeries(host));
      const later = synthetic('Серия, которой ещё не было в данных', [{}, {}]);
      // у своего урока в перенесённой серии команда поставила ссылку на второй пост будущей серии
      const [mine] = await db
        .insert(contentItems)
        .values({ ...lesson('svoy-urok-so-ssylkoy-na-post'), audioLink: postLinks(later)[1]! })
        .returning({ id: contentItems.id });
      await db
        .insert(collectionItems)
        .values({ collectionId: (await seriesId(host))!, contentItemId: mine!.id, position: 1 });

      const report = await seed(db, withSeries(later));
      expect(report).toMatchObject({ audioSeries: 1, audioLessons: 2, audioSeriesSkipped: 0 });
      expect((await itemsOf((await seriesId(later))!)).map((r) => r.link)).toEqual(
        postLinks(later),
      );
    });

    it('серию без постов в данных сид не заводит, а переносит, когда посты появятся', async () => {
      const startPost = nextPost++;
      const announced: Series = {
        title: 'Анонс серии',
        start: `https://t.me/lectures_channel/${startPost}`,
        posts: [],
      };
      expect(await seed(db, withSeries(announced))).toMatchObject({
        audioSeries: 0,
        audioSeriesSkipped: 0,
      });
      // ни черновика, который команда могла бы удалить до появления постов, ни записи в журнале
      expect(await seriesId(announced)).toBeUndefined();
      expect(await imported(announced)).toBe(0);

      const posted: Series = {
        ...announced,
        posts: [
          { post: startPost, n: 1, title: 'Анонс серии: 1', date: '2024-02-01T10:00:00+03:00' },
        ],
      };
      expect(await seed(db, withSeries(posted))).toMatchObject({
        audioSeries: 1,
        audioLessons: 1,
      });
      expect(await imported(posted)).toBe(1);
    });

    it('удалённые уроки сид не возвращает, а ссылку, которую уже меняли в кабинете, не ставит', async () => {
      const [, , , gone, edited] = freeVideos();
      const series = synthetic('Серия с правками', [{ video: gone! }, { video: edited! }, {}]);
      const [teacher] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'teacher'))
        .limit(1);
      // урок в корзине
      await db
        .update(contentItems)
        .set({ deletedAt: new Date(), status: 'archived', verifiedBy: null, verifiedAt: null })
        .where(and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, gone!)));
      // у другого урока ссылку ставили и убрали в кабинете — это есть в журнале
      const [editedRow] = await db
        .select({ id: contentItems.id })
        .from(contentItems)
        .where(and(eq(contentItems.source, 'youtube'), eq(contentItems.externalId, edited!)));
      await db.insert(auditLog).values({
        actorId: teacher!.id,
        action: 'content.edit',
        entity: 'content_item',
        entityId: editedRow!.id,
        before: { audioLink: 'https://t.me/lectures_channel/5' },
        after: { fields: ['audio'], audioLink: null },
      });
      // аудиоурок этого поста уже был и лежит в корзине (после очистки остаётся запись)
      const ownPost = series.posts[2]!.post;
      await db.insert(contentItems).values({
        ...lesson(`udalyonnoe-audio-tg${ownPost}`),
        source: 'telegram',
        externalId: `lectures_channel/${ownPost}`,
        deletedAt: new Date(),
      });

      const report = await seed(db, withSeries(series));
      expect(report).toMatchObject({ audioSeries: 1, audioLinks: 0, audioLessons: 0 });
      const [col] = await db
        .select({ id: collections.id, status: collections.status })
        .from(collections)
        .where(
          and(eq(collections.kind, 'audio_series'), eq(collections.externalUrl, series.start)),
        );
      // в серии только живой урок, и без ссылки: её убрали в кабинете
      expect((await itemsOf(col!.id)).map((r) => [r.id, r.link])).toEqual([[editedRow!.id, null]]);
      expect(col!.status).toBe('published');
      expect(await linkOfVideo(gone!)).toBeNull();
    });
  });

  it('повторный запуск ничего не меняет: ни уроки, ни серии, ни журнал', async () => {
    const snapshot = async () => ({
      lessons: await db.select().from(contentItems).orderBy(contentItems.id),
      collections: await db.select().from(collections).orderBy(collections.id),
      items: await db
        .select()
        .from(collectionItems)
        .orderBy(collectionItems.collectionId, collectionItems.contentItemId),
      journal: await db.select({ n: sql<number>`count(*)::int` }).from(auditLog),
    });
    const before = await snapshot();
    await seed(db, profile);
    expect(await snapshot()).toEqual(before);
  });

  it('Главная: «Продолжить» и «Что нового», без отдельных эфира, опроса и объявления', async () => {
    const rows = await db.select().from(homeBlocks).orderBy(asc(homeBlocks.position));
    expect(rows.map((r) => r.type)).toEqual([
      'continue',
      'start_here',
      'new_episodes',
      'new_for_you',
    ]);
    expect(rows.find((r) => r.type === 'new_episodes')?.title).toEqual({ ru: 'Что нового' });
    expect(rows.find((r) => r.type === 'continue')?.itemLimit).toBe(6);
  });

  it('видимых вкладок 4: Главная, Лекции, Вопросы, Новости', async () => {
    const rows = await db.select().from(navItems).orderBy(navItems.position);
    expect(rows.map((r) => r.key)).toEqual(['home', 'lectures', 'questions', 'news']);
    expect(rows.filter((r) => r.isDefault).map((r) => r.key)).toEqual(['home']);
  });
});

describe('Главная: обновление уже установленного сайта (миграция 0007)', () => {
  // данные миграции: убрать отдельные блоки и переименовать нетронутый ряд «Новые серии»
  const statements = readFileSync(
    new URL('../migrations/0007_home_whats_new.sql', import.meta.url),
    'utf8',
  )
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => !s.startsWith('ALTER TABLE')); // столбец и CHECK уже есть: миграции применены
  const old = [
    { type: 'live_now' as const, title: { ru: 'Эфир сейчас' } },
    { type: 'continue' as const, title: { ru: 'Продолжить' }, itemLimit: 1 },
    { type: 'new_episodes' as const, title: { ru: 'Новые серии' } },
    { type: 'poll' as const, title: { ru: 'Опрос' } },
    { type: 'announcement' as const, title: { ru: 'Объявление' } },
  ];
  const blocks = async () =>
    (await db.select().from(homeBlocks).orderBy(asc(homeBlocks.position))).map((r) => [
      r.type,
      r.title,
      r.itemLimit,
    ]);

  it('убирает эфир, опрос и объявление; «Новые серии» → «Что нового»', async () => {
    const before = await db.select().from(homeBlocks);
    try {
      await db.delete(homeBlocks);
      await db.insert(homeBlocks).values(old.map((b, i) => ({ ...b, position: i })));
      for (const statement of statements) await db.execute(sql.raw(statement));
      expect(await blocks()).toEqual([
        ['continue', { ru: 'Продолжить' }, 6],
        ['new_episodes', { ru: 'Что нового' }, 10],
      ]);
      // название и число карточек, которые поменяли сами, остаются
      await db.delete(homeBlocks);
      await db.insert(homeBlocks).values([
        { type: 'new_episodes', title: { ru: 'Новинки', ce: 'Керланаш' }, position: 0 },
        { type: 'continue', title: { ru: 'Продолжить' }, itemLimit: 3, position: 1 },
      ]);
      for (const statement of statements) await db.execute(sql.raw(statement));
      expect(await blocks()).toEqual([
        ['new_episodes', { ru: 'Новинки', ce: 'Керланаш' }, 10],
        ['continue', { ru: 'Продолжить' }, 3],
      ]);
    } finally {
      await db.delete(homeBlocks);
      await db.insert(homeBlocks).values(before);
    }
  });
});

describe('«Цикл завершён»', () => {
  it('только у плейлиста или аудиосерии', async () => {
    const [course] = await db
      .insert(collections)
      .values({ kind: 'course', slug: 'kurs-finished', title: { ru: 'Курс' } })
      .returning({ id: collections.id });
    const err = await pgError(
      db.update(collections).set({ finishedAt: new Date() }).where(eq(collections.id, course!.id)),
    );
    expect(err.message).toContain('collections_finished_cycle');
    const [series] = await db
      .insert(collections)
      .values({ kind: 'audio_series', slug: 'seriya-finished', title: { ru: 'Серия' } })
      .returning({ id: collections.id });
    await db
      .update(collections)
      .set({ finishedAt: new Date() })
      .where(eq(collections.id, series!.id));
    // завершённый цикл нельзя молча превратить в подборку
    const changed = await pgError(
      db.update(collections).set({ kind: 'collection' }).where(eq(collections.id, series!.id)),
    );
    expect(changed.message).toContain('collections_finished_cycle');
  });
});

describe('публикация только преподавателем', () => {
  it('teacher может опубликовать', async () => {
    const teacher = await createUser('teacher');
    const now = new Date();
    await expect(
      db.insert(contentItems).values({
        ...lesson('ok-teacher'),
        status: 'published',
        publishedAt: now,
        verifiedBy: teacher,
        verifiedAt: now,
      }),
    ).resolves.toBeDefined();
  });

  it.each(['admin', 'editor', 'listener'] as const)('%s не может опубликовать', async (role) => {
    const actor = await createUser(role);
    const now = new Date();
    const err = await pgError(
      db.insert(contentItems).values({
        ...lesson(`no-${role}`),
        status: 'published',
        publishedAt: now,
        verifiedBy: actor,
        verifiedAt: now,
      }),
    );
    expect(err.code).toBe('23514');
    expect(err.message).toContain('only a teacher');
  });

  it('нельзя опубликовать без подтверждения', async () => {
    const err = await pgError(
      db
        .insert(contentItems)
        .values({ ...lesson('no-verify'), status: 'published', publishedAt: new Date() }),
    );
    expect(err.code).toBe('23514');
  });

  it('черновик editor нельзя перевести в published, подставив его же как verified_by', async () => {
    const editor = await createUser('editor');
    const [row] = await db
      .insert(contentItems)
      .values({ ...lesson('draft-editor'), createdBy: editor })
      .returning({ id: contentItems.id });
    const now = new Date();
    const err = await pgError(
      db
        .update(contentItems)
        .set({ status: 'published', publishedAt: now, verifiedBy: editor, verifiedAt: now })
        .where(eq(contentItems.id, row!.id)),
    );
    expect(err.message).toContain('only a teacher');
  });

  it('главы подтверждает только teacher', async () => {
    const admin = await createUser('admin');
    const [item] = await db
      .insert(contentItems)
      .values(lesson('with-chapters'))
      .returning({ id: contentItems.id });
    const err = await pgError(
      db.insert(chapters).values({
        contentItemId: item!.id,
        startSec: 0,
        title: { ru: 'Вступление' },
        verifiedBy: admin,
        verifiedAt: new Date(),
      }),
    );
    expect(err.message).toContain('only a teacher');
  });
});

describe('свой файл урока', () => {
  const asset = (key: string, extra: Partial<typeof mediaAssets.$inferInsert> = {}) => ({
    kind: 'audio' as const,
    storageKey: key,
    mime: 'audio/mpeg',
    sizeBytes: 1000,
    ...extra,
  });

  it('урок с необработанным файлом опубликовать нельзя, с готовым — можно', async () => {
    const teacher = await createUser('teacher');
    const [raw] = await db
      .insert(mediaAssets)
      .values(asset('uploads/raw.mp3', { status: 'uploaded' }))
      .returning({ id: mediaAssets.id });
    const now = new Date();
    const publish = {
      status: 'published' as const,
      publishedAt: now,
      verifiedBy: teacher,
      verifiedAt: now,
    };
    const err = await pgError(
      db.insert(contentItems).values({ ...lesson('media-raw'), mediaAssetId: raw!.id, ...publish }),
    );
    expect(err.message).toContain('processed before publishing');

    await db
      .update(mediaAssets)
      .set({ status: 'ready', playbackKey: 'audio/raw.m4a' })
      .where(eq(mediaAssets.id, raw!.id));
    await expect(
      db
        .insert(contentItems)
        .values({ ...lesson('media-ready'), mediaAssetId: raw!.id, ...publish }),
    ).resolves.toBeDefined();
  });

  it('готовый аудиофайл без файла для прослушивания невозможен', async () => {
    const err = await pgError(
      db.insert(mediaAssets).values(asset('uploads/broken.mp3', { status: 'ready' })),
    );
    expect(err.message).toContain('media_assets_ready_playable');
  });
});

describe('автосинхронизация YouTube', () => {
  it('правило «сразу публиковать» может создать только преподаватель', async () => {
    const teacher = await createUser('teacher');
    const editor = await createUser('editor');
    const [col] = await db
      .insert(collections)
      .values({ kind: 'playlist', slug: 'sync-target', title: { ru: 'Книга' } })
      .returning({ id: collections.id });
    const rule = (externalId: string, createdBy: string, publishMode: 'publish' | 'draft') => ({
      source: 'youtube_playlist' as const,
      externalId,
      targetCollectionId: col!.id,
      createdBy,
      publishMode,
    });

    const err = await pgError(db.insert(importRules).values(rule('PLeditor', editor, 'publish')));
    expect(err.message).toContain('only a teacher');
    await expect(
      db.insert(importRules).values(rule('PLeditorDraft', editor, 'draft')),
    ).resolves.toBeDefined();
    // черновое правило редактора нельзя переключить на публикацию
    const err2 = await pgError(
      db
        .update(importRules)
        .set({ publishMode: 'publish' })
        .where(eq(importRules.externalId, 'PLeditorDraft')),
    );
    expect(err2.message).toContain('only a teacher');
    await expect(
      db.insert(importRules).values(rule('PLteacher', teacher, 'publish')),
    ).resolves.toBeDefined();

    const dup = await pgError(db.insert(importRules).values(rule('PLteacher', teacher, 'draft')));
    expect(dup.message).toContain('import_rules_source_external_uq');
    const bad = await pgError(db.insert(importRules).values(rule('PL bad;', teacher, 'draft')));
    expect(bad.message).toContain('import_rules_external_id');
  });

  it('образец номера — одно число и текст рядом, не регулярное выражение произвольной длины', async () => {
    const teacher = await createUser('teacher');
    const [col] = await db
      .insert(collections)
      .values({ kind: 'playlist', slug: 'template-target', title: { ru: 'Книга' } })
      .returning({ id: collections.id });
    const rule = (externalId: string, numberTemplate: string) => ({
      source: 'youtube_playlist' as const,
      externalId,
      targetCollectionId: col!.id,
      createdBy: teacher,
      publishMode: 'draft' as const,
      numbering: 'title' as const,
      numberTemplate,
    });
    for (const [id, ok] of [
      ['Урок 1', true],
      ['1-ра дакъа', true],
      ['الدرس ١', true],
      ['(.+)+(\\d+)', false], // регулярное выражение: в нём нет числа
      ['Урок 1 из 20', false],
      ['12345', false],
      [`${'а'.repeat(60)}1`, false],
    ] as const) {
      const externalId = `PLtpl${Buffer.from(id).toString('hex').slice(0, 40)}`;
      if (ok) {
        await expect(db.insert(importRules).values(rule(externalId, id))).resolves.toBeDefined();
      } else {
        const err = await pgError(db.insert(importRules).values(rule(externalId, id)));
        expect(err.message, id).toMatch(/import_rules_number_template|value too long/);
      }
    }
  });
});

describe('импорт по ссылкам и плееры VK и Rutube', () => {
  const RT = '0123456789abcdef0123456789abcdef';

  it('адрес плеера — только VK Видео или Rutube по https', async () => {
    for (const [i, embedUrl] of [
      'https://vkvideo.ru/video_ext.php?oid=-1234567&id=456239017&hash=0123456789abcdef',
      'https://vk.com/video_ext.php?oid=1&id=2',
      'https://vk.ru/video_ext.php?oid=-1&id=2&hd=2',
      `https://rutube.ru/play/embed/${RT}/`,
      `https://rutube.ru/play/embed/${RT}`,
      `https://rutube.ru/play/embed/${RT}/?p=PRIVATE1`,
    ].entries()) {
      await expect(
        db.insert(contentItems).values({ ...lesson(`embed-ok-${i}`), format: 'video', embedUrl }),
        embedUrl,
      ).resolves.toBeDefined();
    }
    for (const [i, embedUrl] of [
      'http://vk.com/video_ext.php?oid=1&id=2',
      'https://evil.example/video_ext.php?oid=1&id=2',
      'https://vk.com.evil.example/video_ext.php?oid=1&id=2',
      `https://rutube.ru/video/${RT}/`,
      'https://vk.com/video_ext.php?oid=1&id=2"><script>alert(1)</script>',
      'javascript:alert(1)',
      `https://rutube.ru/play/embed/${RT}/?p=1&autoplay=1"`,
    ].entries()) {
      const err = await pgError(
        db.insert(contentItems).values({ ...lesson(`embed-bad-${i}`), format: 'video', embedUrl }),
      );
      expect(err.message, embedUrl).toContain('content_items_embed_url');
    }
  });

  it('опубликованный урок меняет только преподаватель: название, описание и плеер', async () => {
    // точный текст правила 0006: чтобы тест не прошёл от другого правила с похожим текстом
    const PUBLISHED_EDIT = 'content_items: only a teacher can change published content';
    const teacher = await createUser('teacher');
    const editor = await createUser('editor');
    const published = new Date('2026-01-01T00:00:00Z');
    const [row] = await db
      .insert(contentItems)
      .values({
        ...lesson('published-edit'),
        format: 'video',
        status: 'published',
        publishedAt: published,
        verifiedBy: teacher,
        verifiedAt: published,
      })
      .returning({ id: contentItems.id });
    const where = eq(contentItems.id, row!.id);

    // без нового подтверждения — нельзя, даже если поле меняет сервис от имени редактора
    for (const change of [
      { title: { ru: 'Новое название' } },
      { description: { ru: 'Новое описание' } },
      { embedUrl: `https://rutube.ru/play/embed/${RT}/` },
    ]) {
      const err = await pgError(db.update(contentItems).set(change).where(where));
      expect(err.message, JSON.stringify(change)).toContain(PUBLISHED_EDIT);
    }
    // подтвердить правку может только преподаватель
    const byEditor = await pgError(
      db
        .update(contentItems)
        .set({ title: { ru: 'От редактора' }, verifiedBy: editor, verifiedAt: new Date() })
        .where(where),
    );
    expect(byEditor.message).toContain(PUBLISHED_EDIT);
    await db
      .update(contentItems)
      .set({ title: { ru: 'От преподавателя' }, verifiedBy: teacher, verifiedAt: new Date() })
      .where(where);
    const [after] = await db.select().from(contentItems).where(where);
    expect(after!.title).toEqual({ ru: 'От преподавателя' });

    // место урока и длительность — не содержание: их меняют импорт и обработка файла
    await expect(
      db.update(contentItems).set({ durationSec: 61, sectionId: null }).where(where),
    ).resolves.toBeDefined();
  });

  it('черновик правит команда без подтверждения', async () => {
    const editor = await createUser('editor');
    const [row] = await db
      .insert(contentItems)
      .values({ ...lesson('draft-edit'), format: 'video', createdBy: editor })
      .returning({ id: contentItems.id });
    await expect(
      db
        .update(contentItems)
        .set({ title: { ru: 'Правка' }, embedUrl: `https://rutube.ru/play/embed/${RT}/` })
        .where(eq(contentItems.id, row!.id)),
    ).resolves.toBeDefined();
  });

  it('журнал импорта помнит, откуда запись: синхронизация или ссылки', async () => {
    const [sync] = await db
      .insert(importLog)
      .values({ level: 'info', code: 'added' })
      .returning({ origin: importLog.origin });
    expect(sync!.origin).toBe('youtube_sync');
    const [links] = await db
      .insert(importLog)
      .values({ level: 'error', code: 'not_found', origin: 'links' })
      .returning({ origin: importLog.origin });
    expect(links!.origin).toBe('links');
  });
});

describe('аудио урока в Telegram (ссылка на пост, ADR 0016)', () => {
  it('ссылка — только приведённый вид https://t.me/<канал>/<пост>', async () => {
    for (const [i, audioLink] of [
      'https://t.me/lectures_channel/70',
      'https://t.me/abcd/1',
      'https://t.me/lectures_channel/2147483647',
    ].entries()) {
      await expect(
        db.insert(contentItems).values({ ...lesson(`tg-ok-${i}`), audioLink }),
        audioLink,
      ).resolves.toBeDefined();
    }
    for (const [i, audioLink] of [
      'http://t.me/lectures_channel/70',
      'https://t.me/Lectures_Channel/70',
      'https://t.me/lectures_channel/70?single',
      'https://t.me/c/1612576221/70',
      'https://t.me/s/lectures_channel/70',
      'https://telegram.me/lectures_channel/70',
      'https://t.me.example.ru/lectures_channel/70',
      'https://t.me/lectures_channel/070',
      'https://t.me/lectures_channel/70\n',
      'https://t.me/lectures_channel/70"><script>alert(1)</script>',
      'javascript:alert(1)',
      '',
    ].entries()) {
      const err = await pgError(
        db.insert(contentItems).values({ ...lesson(`tg-bad-${i}`), audioLink }),
      );
      expect(err.message, audioLink).toContain('content_items_audio_link');
    }
  });

  it('аудио бывает у лекции и записи эфира, но не у Shorts, статьи и документа', async () => {
    await expect(
      db.insert(contentItems).values({
        type: 'live_recording',
        format: 'video',
        slug: 'tg-live',
        title: { ru: 'Эфир' },
        audioLink: 'https://t.me/lectures_channel/71',
      }),
    ).resolves.toBeDefined();
    for (const [type, format] of [
      ['short', 'video'],
      ['article', null],
      ['document', null],
    ] as const) {
      const err = await pgError(
        db.insert(contentItems).values({
          type,
          format,
          slug: `tg-${type}`,
          title: { ru: 'Не урок' },
          audioLink: 'https://t.me/lectures_channel/72',
        }),
      );
      expect(err.message, type).toContain('content_items_audio_link_type');
    }
  });

  it('у опубликованного урока ссылку меняет только преподаватель, подтверждая заново', async () => {
    const PUBLISHED_EDIT = 'content_items: only a teacher can change published content';
    const teacher = await createUser('teacher');
    const editor = await createUser('editor');
    const published = new Date('2026-01-01T00:00:00Z');
    const [row] = await db
      .insert(contentItems)
      .values({
        ...lesson('tg-published'),
        format: 'video',
        status: 'published',
        publishedAt: published,
        verifiedBy: teacher,
        verifiedAt: published,
      })
      .returning({ id: contentItems.id });
    const where = eq(contentItems.id, row!.id);

    // поставить, сменить и убрать ссылку без нового подтверждения нельзя
    const err = await pgError(
      db.update(contentItems).set({ audioLink: 'https://t.me/lectures_channel/73' }).where(where),
    );
    expect(err.message).toContain(PUBLISHED_EDIT);
    const byEditor = await pgError(
      db
        .update(contentItems)
        .set({
          audioLink: 'https://t.me/lectures_channel/73',
          verifiedBy: editor,
          verifiedAt: new Date(),
        })
        .where(where),
    );
    expect(byEditor.message).toContain(PUBLISHED_EDIT);

    await db
      .update(contentItems)
      .set({
        audioLink: 'https://t.me/lectures_channel/73',
        verifiedBy: teacher,
        verifiedAt: new Date('2026-01-02T00:00:00Z'),
      })
      .where(where);
    const removed = await pgError(db.update(contentItems).set({ audioLink: null }).where(where));
    expect(removed.message).toContain(PUBLISHED_EDIT);
    await db
      .update(contentItems)
      .set({ audioLink: null, verifiedBy: teacher, verifiedAt: new Date('2026-01-03T00:00:00Z') })
      .where(where);
    const [after] = await db.select().from(contentItems).where(where);
    expect(after!.audioLink).toBeNull();
  });

  it('у черновика ссылку ставит команда без подтверждения', async () => {
    const editor = await createUser('editor');
    const [row] = await db
      .insert(contentItems)
      .values({ ...lesson('tg-draft'), createdBy: editor })
      .returning({ id: contentItems.id });
    await expect(
      db
        .update(contentItems)
        .set({ audioLink: 'https://t.me/lectures_channel/74' })
        .where(eq(contentItems.id, row!.id)),
    ).resolves.toBeDefined();
  });
});

describe('материалы урока и плейлиста (PDF и Word, ADR 0013)', () => {
  let n = 0;
  async function file(
    kind: 'pdf' | 'document' | 'audio',
    status: 'uploaded' | 'ready' = 'ready',
  ): Promise<string> {
    n += 1;
    const [row] = await db
      .insert(mediaAssets)
      .values({
        kind,
        storageKey: `uploads/attachment-${n}`,
        mime: kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
        sizeBytes: 1000,
        status,
        ...(kind === 'audio' && status === 'ready' ? { playbackKey: `audio/a-${n}.m4a` } : {}),
      })
      .returning({ id: mediaAssets.id });
    return row!.id;
  }
  async function item(): Promise<string> {
    n += 1;
    const [row] = await db
      .insert(contentItems)
      .values(lesson(`attachment-owner-${n}`))
      .returning({ id: contentItems.id });
    return row!.id;
  }
  const doc = async (extra: Partial<typeof attachments.$inferInsert> = {}) => ({
    contentItemId: await item(),
    mediaAssetId: await file('pdf'),
    title: { ru: 'Конспект' },
    position: 1,
    ...extra,
  });

  it('у материала ровно один владелец: урок или плейлист', async () => {
    const [col] = await db
      .insert(collections)
      .values({ kind: 'playlist', slug: 'attachment-col', title: { ru: 'Книга' } })
      .returning({ id: collections.id });
    const none = await pgError(db.insert(attachments).values(await doc({ contentItemId: null })));
    expect(none.message).toContain('attachments_one_owner');
    const both = await pgError(db.insert(attachments).values(await doc({ collectionId: col!.id })));
    expect(both.message).toContain('attachments_one_owner');
    await expect(
      db.insert(attachments).values(await doc({ contentItemId: null, collectionId: col!.id })),
    ).resolves.toBeDefined();
  });

  it('файл — только проверенный PDF или Word', async () => {
    for (const mediaAssetId of [await file('audio'), await file('pdf', 'uploaded')]) {
      const err = await pgError(db.insert(attachments).values(await doc({ mediaAssetId })));
      expect(err.message).toContain('checked PDF or Word');
    }
    await expect(
      db.insert(attachments).values(await doc({ mediaAssetId: await file('document') })),
    ).resolves.toBeDefined();
    // подменить файл готового материала на звук тоже нельзя
    const [row] = await db
      .insert(attachments)
      .values(await doc())
      .returning({ id: attachments.id });
    const swap = await pgError(
      db
        .update(attachments)
        .set({ mediaAssetId: await file('audio') })
        .where(eq(attachments.id, row!.id)),
    );
    expect(swap.message).toContain('checked PDF or Word');
  });

  it('подтверждает только преподаватель', async () => {
    for (const role of ['admin', 'editor', 'listener'] as const) {
      const actor = await createUser(role);
      const err = await pgError(
        db.insert(attachments).values(await doc({ verifiedBy: actor, verifiedAt: new Date() })),
      );
      expect(err.message, role).toContain('only a teacher can verify attachments');
    }
    const teacher = await createUser('teacher');
    const pair = await pgError(db.insert(attachments).values(await doc({ verifiedBy: teacher })));
    expect(pair.message).toContain('attachments_verified_pair');
    await expect(
      db.insert(attachments).values(await doc({ verifiedBy: teacher, verifiedAt: new Date() })),
    ).resolves.toBeDefined();
    // неподтверждённый материал редактора подтвердить «от его имени» нельзя
    const editor = await createUser('editor');
    const [draft] = await db
      .insert(attachments)
      .values(await doc({ createdBy: editor }))
      .returning({ id: attachments.id });
    const self = await pgError(
      db
        .update(attachments)
        .set({ verifiedBy: editor, verifiedAt: new Date() })
        .where(eq(attachments.id, draft!.id)),
    );
    expect(self.message).toContain('only a teacher can verify attachments');
  });

  it('подтверждённый материал меняет только преподаватель, подтверждая заново', async () => {
    const teacher = await createUser('teacher');
    const editor = await createUser('editor');
    const at = new Date(Date.now() - 60_000);
    const [row] = await db
      .insert(attachments)
      .values(await doc({ verifiedBy: teacher, verifiedAt: at }))
      .returning({ id: attachments.id });
    const where = eq(attachments.id, row!.id);
    // правка без нового подтверждения (так правил бы редактор)
    const silent = await pgError(
      db
        .update(attachments)
        .set({ title: { ru: 'Другое' } })
        .where(where),
    );
    expect(silent.message).toContain('only a teacher can change a verified attachment');
    // снять подтверждение и одновременно переименовать нельзя
    const hide = await pgError(
      db
        .update(attachments)
        .set({ title: { ru: 'Другое' }, verifiedBy: null, verifiedAt: null })
        .where(where),
    );
    expect(hide.message).toContain('only a teacher can change a verified attachment');
    // переподтвердить от имени редактора нельзя
    const asEditor = await pgError(
      db
        .update(attachments)
        .set({ title: { ru: 'Другое' }, verifiedBy: editor, verifiedAt: new Date() })
        .where(where),
    );
    expect(asEditor.message).toContain('only a teacher');
    // перенести к другому уроку молча нельзя
    const moved = await pgError(
      db
        .update(attachments)
        .set({ contentItemId: await item() })
        .where(where),
    );
    expect(moved.message).toContain('only a teacher can change a verified attachment');
    await db
      .update(attachments)
      .set({ title: { ru: 'Другое' }, verifiedBy: teacher, verifiedAt: new Date() })
      .where(where);
    // порядок — не содержание: его меняет и команда
    await db.update(attachments).set({ position: 2 }).where(where);
  });

  it('файл материала нельзя удалить, пока материал есть; урок удаляется вместе с материалами', async () => {
    const owner = await item();
    const values = await doc({ contentItemId: owner });
    await db.insert(attachments).values(values);
    const err = await pgError(
      db.delete(mediaAssets).where(eq(mediaAssets.id, values.mediaAssetId)),
    );
    expect(err.code).toBe('23503');
    await db.delete(contentItems).where(eq(contentItems.id, owner));
    const left = await db
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.mediaAssetId, values.mediaAssetId));
    expect(left).toEqual([]);
  });
});

describe('ограничения содержимого', () => {
  it('у лекции ровно один формат: без формата нельзя', async () => {
    const err = await pgError(
      db.insert(contentItems).values({ type: 'lesson', slug: 'no-format', title: { ru: 'X' } }),
    );
    expect(err.message).toContain('content_items_format_by_type');
  });

  it('Shorts — только видео', async () => {
    const err = await pgError(
      db
        .insert(contentItems)
        .values({ type: 'short', format: 'audio', slug: 'short-audio', title: { ru: 'X' } }),
    );
    expect(err.message).toContain('content_items_short_is_video');
  });

  it.each([{}, { ru: '' }, { ru: '  ' }, { en: 'Lesson' } as object])(
    'пустое название %j нельзя',
    async (title) => {
      const err = await pgError(db.insert(contentItems).values({ ...lesson('no-title'), title }));
      expect(err.message).toContain('content_items_title_text');
    },
  );

  it('название может быть только на арабском: русский не обязателен', async () => {
    await expect(
      db.insert(contentItems).values({ ...lesson('only-ar'), title: { ar: 'درس' } }),
    ).resolves.toBeDefined();
  });
});

describe('журнал действий', () => {
  it('только дополняется: UPDATE, DELETE и TRUNCATE запрещены', async () => {
    const [row] = await db
      .insert(auditLog)
      .values({ action: 'test', entity: 'test' })
      .returning({ id: auditLog.id });
    expect(
      (await pgError(db.update(auditLog).set({ action: 'x' }).where(eq(auditLog.id, row!.id))))
        .message,
    ).toContain('append-only');
    expect((await pgError(db.delete(auditLog).where(eq(auditLog.id, row!.id)))).message).toContain(
      'append-only',
    );
    expect((await pgError(db.execute(sql`TRUNCATE audit_log`))).message).toContain('append-only');
  });
});

describe('вкладки нижней панели', () => {
  it('нельзя оставить меньше 2 видимых', async () => {
    const err = await pgError(
      db.transaction(async (tx) => {
        await tx
          .update(navItems)
          .set({ visible: false })
          .where(sql`${navItems.key} IN ('lectures', 'questions', 'news')`);
      }),
    );
    expect(err.message).toContain('visible tabs must be 2..5');
  });

  it('можно скрыть одну вкладку и вернуть её', async () => {
    await db.update(navItems).set({ visible: false }).where(eq(navItems.key, 'news'));
    await db.update(navItems).set({ visible: true }).where(eq(navItems.key, 'news'));
  });

  it('нельзя больше 5 видимых', async () => {
    const err = await pgError(
      db.insert(navItems).values([
        { key: 'x1', label: { ru: 'X1' }, icon: 'x', href: '/x1', position: 10 },
        { key: 'x2', label: { ru: 'X2' }, icon: 'x', href: '/x2', position: 11 },
      ]),
    );
    expect(err.message).toContain('visible tabs must be 2..5');
  });

  it('ссылка вкладки — только внутренний путь', async () => {
    const err = await pgError(
      db.update(navItems).set({ href: 'https://evil.example' }).where(eq(navItems.key, 'news')),
    );
    expect(err.message).toContain('nav_items_href_internal');
  });
});
