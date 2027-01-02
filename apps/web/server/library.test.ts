import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { coverFor, createLibrary, embedFor, episodeSince, type Library } from './library';

let db: Database;
let stop: () => Promise<void>;
let lib: Library;

const T0 = new Date('2026-12-01T00:00:00Z');
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  lib = createLibrary(db);

  const [teacher] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  const verified = { verifiedBy: teacher!.id, verifiedAt: T0 };

  const [playlists, videos, , hidden] = await db
    .insert(schema.sections)
    .values([
      {
        key: 'playlists',
        kind: 'playlists',
        navKey: 'lectures',
        label: { ru: 'Плейлисты' },
        position: 0,
      },
      { key: 'videos', kind: 'videos', navKey: 'lectures', label: { ru: 'Видео' }, position: 1 },
      { key: 'shorts', kind: 'shorts', navKey: 'lectures', label: { ru: 'Shorts' }, position: 2 },
      {
        key: 'hidden',
        kind: 'videos',
        navKey: 'lectures',
        label: { ru: 'Скрытый' },
        position: 3,
        visible: false,
      },
    ])
    .returning({ id: schema.sections.id });

  const video = (n: number, extra: Partial<typeof schema.contentItems.$inferInsert> = {}) => ({
    type: 'lesson' as const,
    format: 'video' as const,
    slug: `v${n}`,
    title: { ru: `Урок ${n}` },
    status: 'published' as const,
    publishedAt: day(n),
    source: 'youtube' as const,
    externalId: `vid${String(n).padStart(8, '0')}`,
    ...verified,
    ...extra,
  });

  const items = await db
    .insert(schema.contentItems)
    .values([
      video(1, { sectionId: playlists!.id }),
      video(2, { sectionId: playlists!.id }),
      video(3, { sectionId: playlists!.id }),
      video(4, { sectionId: videos!.id }),
      video(5, { sectionId: videos!.id }),
      video(6, { sectionId: videos!.id, status: 'draft', verifiedBy: null, verifiedAt: null }),
      video(7, { sectionId: videos!.id, deletedAt: day(8) }),
      video(8, { sectionId: hidden!.id }),
      video(9, {
        sectionId: videos!.id,
        embedUrl: 'https://rutube.ru/play/embed/0123456789abcdef0123456789abcdef',
      }),
    ])
    .returning({ id: schema.contentItems.id, slug: schema.contentItems.slug });
  const id = (slug: string) => items.find((i) => i.slug === slug)!.id;

  const cols = await db
    .insert(schema.collections)
    .values([
      {
        kind: 'playlist',
        sectionId: playlists!.id,
        slug: 'kniga',
        title: { ru: 'Книга' },
        status: 'published',
        position: 0,
        createdAt: T0,
      },
      {
        kind: 'playlist',
        sectionId: playlists!.id,
        slug: 'draft-list',
        title: { ru: 'Черновик' },
        status: 'draft',
        position: 1,
      },
      {
        kind: 'playlist',
        sectionId: playlists!.id,
        slug: 'empty',
        title: { ru: 'Пустой' },
        status: 'published',
        position: 2,
      },
      {
        kind: 'playlist',
        sectionId: hidden!.id,
        slug: 'hidden-list',
        title: { ru: 'В скрытом' },
        status: 'published',
        position: 3,
      },
    ])
    .returning({ id: schema.collections.id });
  await db.insert(schema.collectionItems).values([
    { collectionId: cols[0]!.id, contentItemId: id('v2'), position: 0 },
    { collectionId: cols[0]!.id, contentItemId: id('v6'), position: 1 }, // черновик — пропускается
    { collectionId: cols[0]!.id, contentItemId: id('v1'), position: 2 },
    { collectionId: cols[0]!.id, contentItemId: id('v3'), position: 3 },
    { collectionId: cols[1]!.id, contentItemId: id('v3'), position: 0 },
    { collectionId: cols[3]!.id, contentItemId: id('v4'), position: 0 },
  ]);
});
afterAll(async () => stop?.());

describe('библиотека для слушателя', () => {
  it('показывает только видимые разделы по порядку', async () => {
    expect((await lib.sections()).map((s) => s.key)).toEqual(['playlists', 'videos', 'shorts']);
  });

  it('числа для Главной — только то, что слушатель может открыть', async () => {
    // видимый плейлист один — «Книга»; уроки v1–v5 и v9: черновик, удалённый
    // и урок в скрытом разделе не считаются, как и пустой и черновой плейлисты
    expect(await lib.stats()).toEqual({ playlists: 1, lectures: 6, shorts: 0 });
  });

  it('плейлисты: только опубликованные и непустые, обложка — первый урок по порядку', async () => {
    const list = await lib.collections('playlists');
    expect(list).toEqual([
      {
        slug: 'kniga',
        title: { ru: 'Книга' },
        isBook: false,
        itemCount: 3,
        cover: '/media/yt/vid00000002',
        // последний опубликованный урок (v3), черновик v6 не считается
        latestEpisodeAt: day(3),
      },
    ]);
  });

  it('«Новые серии»: по одной последней серии из видимого опубликованного плейлиста за срок', async () => {
    const at = createLibrary(db, () => day(5));
    // за 3 дня: в «Книге» последняя опубликованная — v3 (черновик v6 новее, но не считается);
    // черновой плейлист и плейлист в скрытом разделе не показываются
    expect((await at.newEpisodes(10, 3)).map((e) => [e.slug, e.collection.slug])).toEqual([
      ['v3', 'kniga'],
    ]);
    expect(await at.newEpisodes(10, 1)).toEqual([]); // v3 вышла 2 дня назад
    expect(await at.newEpisodes(10, 0)).toEqual([]); // бейдж выключен
    expect(await at.newEpisodes(0, 3)).toEqual([]);
  });

  it('«Что нового»: завершённый цикл не показывается; плейлист и уроки слушателю видны', async () => {
    const at = createLibrary(db, () => day(5));
    const [kniga] = await db
      .select({ id: schema.collections.id })
      .from(schema.collections)
      .where(eq(schema.collections.slug, 'kniga'));
    const where = eq(schema.collections.id, kniga!.id);
    await db
      .update(schema.collections)
      .set({ finishedAt: day(4) })
      .where(where);
    try {
      expect(await at.newEpisodes(10, 3)).toEqual([]);
      expect((await at.collections('playlists')).map((c) => c.slug)).toEqual(['kniga']);
      // урок открывается, и в плеере видно его место в цикле
      expect((await at.lesson('v3', 'kniga'))?.collection).toMatchObject({ slug: 'kniga' });
      // гостю «Продолжить» по истории на устройстве ведёт дальше по завершённому циклу;
      // длительность — у самого урока (гость её не присылает)
      await db
        .update(schema.contentItems)
        .set({ durationSec: 900 })
        .where(eq(schema.contentItems.slug, 'v1'));
      expect(
        await at.resume(
          [
            { slug: 'v2', completed: true, positionSec: 0 },
            { slug: 'v4', completed: false, positionSec: 0 },
          ],
          6,
        ),
      ).toMatchObject([
        { slug: 'v1', positionSec: 0, durationSec: 900, collection: { slug: 'kniga' } },
        { slug: 'v4', positionSec: 0, collection: null },
      ]);
    } finally {
      await db.update(schema.collections).set({ finishedAt: null }).where(where);
      await db
        .update(schema.contentItems)
        .set({ durationSec: null })
        .where(eq(schema.contentItems.slug, 'v1'));
    }
    // отметку сняли — цикл снова в «Что нового»
    expect((await at.newEpisodes(10, 3)).map((e) => e.slug)).toEqual(['v3']);
  });

  it('«Новые серии»: урок сразу в двух плейлистах — одна карточка', async () => {
    const [teacher] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.role, 'teacher'))
      .limit(1);
    const [section] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.key, 'playlists'));
    const cols = await db
      .insert(schema.collections)
      .values(
        ['twice-a', 'twice-b'].map((slug, i) => ({
          kind: 'playlist' as const,
          sectionId: section!.id,
          slug,
          title: { ru: slug },
          status: 'published' as const,
          position: 20 + i,
          createdAt: T0,
        })),
      )
      .returning({ id: schema.collections.id });
    const [lesson] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: 'twice',
        title: { ru: 'В двух плейлистах' },
        status: 'published',
        publishedAt: day(4),
        verifiedBy: teacher!.id,
        verifiedAt: day(4),
      })
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values(cols.map((c) => ({ collectionId: c.id, contentItemId: lesson!.id, position: 0 })));
    try {
      const slugs = (await createLibrary(db, () => day(5)).newEpisodes(10, 3)).map((e) => e.slug);
      // одна карточка; последняя серия «Книги» на месте — следом за более новой
      expect(slugs).toEqual(['twice', 'v3']);
    } finally {
      // урок мешал бы другим проверкам «нового»; пустые плейлисты слушателю не видны
      await db
        .delete(schema.collectionItems)
        .where(eq(schema.collectionItems.contentItemId, lesson!.id));
      await db.delete(schema.contentItems).where(eq(schema.contentItems.id, lesson!.id));
    }
  });

  it('плейлист, перенесённый целиком (уроки не новее самого плейлиста), не считается «новыми сериями»', async () => {
    const [teacher] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.role, 'teacher'))
      .limit(1);
    const [section] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.key, 'playlists'));
    const verified = { verifiedBy: teacher!.id, verifiedAt: T0 };
    const [col] = await db
      .insert(schema.collections)
      .values({
        kind: 'playlist',
        sectionId: section!.id,
        slug: 'together',
        title: { ru: 'Разом' },
        status: 'published',
        position: 9,
        createdAt: day(0),
      })
      .returning({ id: schema.collections.id });
    const items = await db
      .insert(schema.contentItems)
      .values(
        [1, 2].map((n) => ({
          type: 'lesson' as const,
          format: 'video' as const,
          slug: `together-${n}`,
          title: { ru: `Разом ${n}` },
          status: 'published' as const,
          publishedAt: day(0),
          ...verified,
        })),
      )
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values(
        items.map((i, position) => ({ collectionId: col!.id, contentItemId: i.id, position })),
      );
    const at = createLibrary(db, () => day(1));
    expect((await at.newEpisodes(10, 3)).map((e) => e.collection.slug)).not.toContain('together');
    const card = (await at.collections('playlists')).find((c) => c.slug === 'together');
    expect(card?.latestEpisodeAt).toBeNull();
    expect((await at.collection('together'))?.createdAt).toEqual(day(0));

    // старый ролик, добавленный в плейлист позже, не делает «новыми» остальные уроки
    const [old] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: 'together-old',
        title: { ru: 'Старый' },
        status: 'published',
        publishedAt: new Date(day(0).getTime() - 300 * 86_400_000),
        ...verified,
      })
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values({ collectionId: col!.id, contentItemId: old!.id, position: 2 });
    expect((await at.newEpisodes(10, 3)).map((e) => e.collection.slug)).not.toContain('together');
    expect(
      (await at.collections('playlists')).find((c) => c.slug === 'together')?.latestEpisodeAt,
    ).toBeNull();
  });

  it('порог «новой серии» в плейлисте: не раньше срока и позже появления плейлиста', () => {
    expect(episodeSince(null, day(1))).toBeNull();
    expect(episodeSince(day(2), null)).toEqual(day(2));
    expect(episodeSince(day(2), day(1))).toEqual(day(2));
    expect(episodeSince(day(2), day(3))!.getTime()).toBe(day(3).getTime() + 1);
  });

  it('раздел: только опубликованное и не удалённое, новые сверху, с постраничностью', async () => {
    const first = await lib.items('videos', { page: 1, pageSize: 2 });
    expect(first.total).toBe(3);
    expect(first.items.map((i) => i.slug)).toEqual(['v9', 'v5']);
    const second = await lib.items('videos', { page: 2, pageSize: 2 });
    expect(second.items.map((i) => i.slug)).toEqual(['v4']);
    expect((await lib.items('hidden', { page: 1, pageSize: 10 })).total).toBe(0);
  });

  it('раздел без уроков из плейлистов: остаются только те, что иначе не найти', async () => {
    // v1–v3 лежат в опубликованном «kniga»; v4 — только в списке скрытого раздела
    const inLists = await lib.items('playlists', { page: 1, pageSize: 10 });
    expect(inLists.total).toBe(3);
    const none = await lib.items('playlists', { page: 1, pageSize: 10, loose: true });
    expect(none).toEqual({ items: [], total: 0 });
    const loose = await lib.items('videos', { page: 1, pageSize: 10, loose: true });
    expect(loose.items.map((i) => i.slug)).toEqual(['v9', 'v5', 'v4']);
    expect(loose.total).toBe(3);
  });

  it('плейлист: уроки по порядку, черновики скрыты; пустой плейлист не открывается', async () => {
    const col = await lib.collection('kniga');
    expect(col?.items.map((i) => i.slug)).toEqual(['v2', 'v1', 'v3']);
    expect(col?.section).toEqual({ key: 'playlists', label: { ru: 'Плейлисты' } });
    expect(await lib.collection('draft-list')).toBeNull();
    // опубликован, но опубликованных уроков нет (например, синхронизация с черновиками)
    expect(await lib.collection('empty')).toBeNull();
    expect((await lib.sitemap()).collections.map((c) => c.slug)).not.toContain('empty');
    expect((await lib.search('Пустой', { page: 1, pageSize: 10 })).collections).toEqual([]);
  });

  it('одинаковые места в плейлисте: порядок всё равно один и тот же (по дате, затем по адресу)', async () => {
    const [section] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.key, 'playlists'));
    const [teacher] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.role, 'teacher'))
      .limit(1);
    const [col] = await db
      .insert(schema.collections)
      .values({
        kind: 'playlist',
        sectionId: section!.id,
        slug: 'ties',
        title: { ru: 'Совпадения' },
        status: 'published',
        position: 10,
      })
      .returning({ id: schema.collections.id });
    const rows = await db
      .insert(schema.contentItems)
      .values(
        (['tie-b', 'tie-a', 'tie-c'] as const).map((slug) => ({
          type: 'lesson' as const,
          format: 'video' as const,
          slug,
          title: { ru: slug },
          status: 'published' as const,
          publishedAt: slug === 'tie-c' ? day(0) : day(1),
          verifiedBy: teacher!.id,
          verifiedAt: T0,
          sectionId: section!.id,
        })),
      )
      .returning({ id: schema.contentItems.id, slug: schema.contentItems.slug });
    await db
      .insert(schema.collectionItems)
      .values(rows.map((r) => ({ collectionId: col!.id, contentItemId: r.id, position: 0 })));
    expect((await lib.collection('ties'))?.items.map((i) => i.slug)).toEqual([
      'tie-c',
      'tie-a',
      'tie-b',
    ]);
    expect((await lib.lesson('tie-a', 'ties'))?.collection).toMatchObject({
      prev: { slug: 'tie-c' },
      next: { slug: 'tie-b' },
    });
  });

  it('лекция с видео и аудио: без ?list — её плейлист, из аудиосерии — аудиосерия', async () => {
    const [teacher] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.role, 'teacher'))
      .limit(1);
    const [section] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.key, 'playlists'));
    // аудиосерия стоит раньше плейлиста: по одному порядку выбрали бы её
    const cols = await db
      .insert(schema.collections)
      .values([
        {
          kind: 'audio_series' as const,
          sectionId: section!.id,
          slug: 'both-audio',
          title: { ru: 'Серия в Telegram' },
          status: 'published' as const,
          position: 0,
          createdAt: T0,
        },
        {
          kind: 'playlist' as const,
          sectionId: section!.id,
          slug: 'both-video',
          title: { ru: 'Плейлист YouTube' },
          status: 'published' as const,
          position: 30,
          createdAt: T0,
        },
      ])
      .returning({ id: schema.collections.id });
    const [lesson] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: 'both',
        title: { ru: 'Лекция с видео и аудио' },
        status: 'published',
        publishedAt: T0,
        source: 'youtube',
        externalId: 'vidboth0001',
        audioLink: 'https://t.me/lectures_channel/5',
        verifiedBy: teacher!.id,
        verifiedAt: T0,
      })
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values(cols.map((c) => ({ collectionId: c.id, contentItemId: lesson!.id, position: 0 })));
    try {
      const plain = await lib.lesson('both');
      expect(plain).toMatchObject({
        audioLink: 'https://t.me/lectures_channel/5',
        collection: { slug: 'both-video', kind: 'playlist' },
      });
      expect((await lib.lesson('both', 'both-audio'))?.collection).toMatchObject({
        slug: 'both-audio',
        kind: 'audio_series',
      });
      // у урока без ссылки — null
      expect((await lib.lesson('v1'))?.audioLink).toBeNull();
      // CHECK в базе пропускает и служебный адрес t.me (приглашение), и слишком большой
      // номер поста; в href слушателю такое не попадает — разбор отбрасывает
      for (const [i, link] of [
        'https://t.me/joinchat/12345678',
        'https://t.me/lectures_channel/2147483648',
      ].entries()) {
        // правка опубликованного урока — с новым временем подтверждения
        const verifiedAt = new Date(Date.now() + (i + 1) * 1000);
        await db
          .update(schema.contentItems)
          .set({ audioLink: link, verifiedBy: teacher!.id, verifiedAt })
          .where(eq(schema.contentItems.id, lesson!.id));
        expect((await lib.lesson('both'))?.audioLink, link).toBeNull();
      }
    } finally {
      await db
        .delete(schema.collectionItems)
        .where(eq(schema.collectionItems.contentItemId, lesson!.id));
      await db.delete(schema.contentItems).where(eq(schema.contentItems.id, lesson!.id));
    }
  });

  it('урок: соседи в плейлисте без черновиков', async () => {
    const lesson = await lib.lesson('v1');
    expect(lesson?.collection).toMatchObject({
      slug: 'kniga',
      position: 2,
      total: 3,
      prev: { slug: 'v2' },
      next: { slug: 'v3' },
    });
    expect(lesson?.embed).toEqual({ provider: 'youtube', videoId: 'vid00000001', vertical: false });
  });

  it('список под плеером: до восьми уроков, открытый среди них, номера по всей серии', async () => {
    const [u] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const [c] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'dlinnyj', title: { ru: 'Длинный' }, status: 'published' })
      .returning({ id: schema.collections.id });
    const rows = await db
      .insert(schema.contentItems)
      .values(
        Array.from({ length: 12 }, (_, i) => ({
          type: 'lesson' as const,
          format: 'video' as const,
          slug: `long-${i}`,
          title: { ru: `Беседа ${i}` },
          status: 'published' as const,
          publishedAt: new Date('2025-01-01T00:00:00Z'),
          verifiedBy: u!.id,
          verifiedAt: T0,
        })),
      )
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values(rows.map((r, position) => ({ collectionId: c!.id, contentItemId: r.id, position })));
    const around = async (i: number) => {
      const a = (await lib.lesson(`long-${i}`))!.collection!.around;
      return [a.offset, a.items.map((x) => x.slug)] as const;
    };
    const window = (from: number) => Array.from({ length: 8 }, (_, i) => `long-${from + i}`);
    expect(await around(0)).toEqual([0, window(0)]);
    expect(await around(5)).toEqual([3, window(3)]);
    expect(await around(11)).toEqual([4, window(4)]);
    // убрать за собой: другие проверки считают уроки сайта
    await db.delete(schema.collections).where(eq(schema.collections.id, c!.id));
    for (const r of rows)
      await db.delete(schema.contentItems).where(eq(schema.contentItems.id, r.id));
  });

  it('черновик, удалённый урок и урок неизвестного slug не открываются', async () => {
    // вне плейлистов «назад» ведёт в раздел
    expect(await lib.lesson('v5')).toMatchObject({ collection: null, section: { key: 'videos' } });
    expect(await lib.lesson('v6')).toBeNull();
    expect(await lib.lesson('v7')).toBeNull();
    expect(await lib.lesson('nope')).toBeNull();
  });

  it('урок из черновика плейлиста не получает соседей из него', async () => {
    const lesson = await lib.lesson('v3', 'draft-list');
    expect(lesson?.collection?.slug).toBe('kniga');
  });

  it('предпочитает пару в Rutube встроенному YouTube', async () => {
    expect((await lib.lesson('v9'))?.embed).toEqual({
      provider: 'rutube',
      src: 'https://rutube.ru/play/embed/0123456789abcdef0123456789abcdef',
      vertical: false,
    });
  });

  it('прокси обложек знает только опубликованные ролики', async () => {
    expect(await lib.hasYoutubeVideo('vid00000001')).toBe(true);
    expect(await lib.hasYoutubeVideo('vid00000006')).toBe(false);
    expect(await lib.hasYoutubeVideo('zzzzzzzzzzz')).toBe(false);
  });

  it('скрытый раздел прячет и свои материалы: урок, обложку, sitemap, плейлист', async () => {
    expect(await lib.lesson('v8')).toBeNull();
    expect(await lib.hasYoutubeVideo('vid00000008')).toBe(false);
    const map = await lib.sitemap();
    expect(map.lessons.map((l) => l.slug)).not.toContain('v8');
    expect(map.lessons.map((l) => l.slug)).not.toContain('v6');
    expect(map.collections.map((c) => c.slug)).not.toContain('hidden-list');
    expect(map.collections.map((c) => c.slug)).not.toContain('draft-list');
    expect(await lib.collection('hidden-list')).toBeNull();
  });

  it('к карточке дописывается плейлист урока; черновик плейлиста и «без плейлиста» — null', async () => {
    const cards = await lib.withCycles([{ slug: 'v1' }, { slug: 'v4' }, { slug: 'нет такого' }]);
    const lesson = await lib.lesson('v1');
    expect(lesson!.collection).not.toBeNull();
    // тот же плейлист, что откроет страница урока
    expect(cards[0]!.collection).toEqual({
      slug: lesson!.collection!.slug,
      title: lesson!.collection!.title,
    });
    expect(cards[2]!.collection).toBeNull();
    const [draft] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'wc-draft', title: { ru: 'Черновик' }, status: 'draft' })
      .returning({ id: schema.collections.id });
    const [v5] = await db
      .select({ id: schema.contentItems.id })
      .from(schema.contentItems)
      .where(eq(schema.contentItems.slug, 'v5'));
    await db
      .insert(schema.collectionItems)
      .values({ collectionId: draft!.id, contentItemId: v5!.id, position: 0 });
    expect((await lib.withCycles([{ slug: 'v5' }]))[0]!.collection).toBeNull();
    await db.delete(schema.collections).where(eq(schema.collections.id, draft!.id));
    expect(await lib.withCycles([])).toEqual([]);
  });

  it('новое — последние опубликованные уроки', async () => {
    expect((await lib.latest(3)).map((i) => i.slug)).toEqual(['v9', 'v5', 'v4']);
  });
});

describe('встраивание и обложки', () => {
  const yt = { type: 'lesson', source: 'youtube', externalId: 'abcdefghijk', embedUrl: null };

  it('не пропускает чужие домены, http и неверные пути', () => {
    for (const embedUrl of [
      'https://evil.example/video_ext.php',
      'http://vk.com/video_ext.php?oid=1&id=2',
      'https://vk.com/../evil',
      'https://rutube.ru/video/0123456789abcdef0123456789abcdef/',
      'javascript:alert(1)',
      'не ссылка',
    ]) {
      expect(embedFor({ ...yt, embedUrl })).toEqual({
        provider: 'youtube',
        videoId: 'abcdefghijk',
        vertical: false,
      });
    }
  });

  it('принимает плеер VK Видео', () => {
    expect(
      embedFor({ ...yt, embedUrl: 'https://vkvideo.ru/video_ext.php?oid=-1&id=2&hd=2' }),
    ).toEqual({
      provider: 'vk',
      src: 'https://vkvideo.ru/video_ext.php?oid=-1&id=2&hd=2',
      vertical: false,
    });
  });

  it('принимает плеер VK на новом домене vk.ru; Shorts с VK и Rutube — вертикально', () => {
    expect(embedFor({ ...yt, embedUrl: 'https://vk.ru/video_ext.php?oid=-1&id=2' })).toEqual({
      provider: 'vk',
      src: 'https://vk.ru/video_ext.php?oid=-1&id=2',
      vertical: false,
    });
    const RT = '0123456789abcdef0123456789abcdef';
    expect(
      embedFor({
        type: 'short',
        source: 'rutube',
        externalId: RT,
        embedUrl: `https://rutube.ru/play/embed/${RT}/`,
      }),
    ).toEqual({ provider: 'rutube', src: `https://rutube.ru/play/embed/${RT}/`, vertical: true });
  });

  it('Shorts встраиваются вертикально; без источника встраивания нет', () => {
    expect(embedFor({ ...yt, type: 'short' })).toMatchObject({ vertical: true });
    expect(embedFor({ ...yt, source: 'upload' })).toBeNull();
    expect(embedFor({ ...yt, externalId: 'bad id!' })).toBeNull();
  });

  it('обложки Rutube и VK — тоже через свой сервер, только для корректного id', () => {
    const RT = '0123456789abcdef0123456789abcdef';
    expect(coverFor({ source: 'rutube', externalId: RT })).toBe(`/media/rt/${RT}`);
    expect(coverFor({ source: 'vk', externalId: '-1234567_456239017' })).toBe(
      '/media/vk/-1234567_456239017',
    );
    expect(coverFor({ source: 'rutube', externalId: '../x' })).toBeNull();
    expect(coverFor({ source: 'vk', externalId: '1_2_3' })).toBeNull();
    expect(coverFor({ source: 'vk', externalId: null })).toBeNull();
  });

  it('обложка только для корректного id YouTube', () => {
    expect(coverFor({ source: 'youtube', externalId: 'abcdefghijk' })).toBe(
      '/media/yt/abcdefghijk',
    );
    expect(coverFor({ source: 'youtube', externalId: '../../etc' })).toBeNull();
    expect(coverFor({ source: 'upload', externalId: null })).toBeNull();
  });
});

describe('свой аудиофайл урока', () => {
  beforeAll(async () => {
    const [teacher] = await db
      .insert(schema.users)
      .values({ role: 'teacher' })
      .returning({ id: schema.users.id });
    const asset = async (status: 'uploaded' | 'ready') => {
      const id = crypto.randomUUID();
      await db.insert(schema.mediaAssets).values({
        id,
        kind: 'audio',
        storageKey: `uploads/${id}`,
        mime: 'audio/mpeg',
        sizeBytes: 1,
        status,
        ...(status === 'ready' ? { playbackKey: `media/${id}/listen.m4a` } : {}),
      });
      return id;
    };
    const ready = await asset('ready');
    const raw = await asset('uploaded');
    const audio = (slug: string, mediaAssetId: string, published: boolean) => ({
      type: 'lesson' as const,
      format: 'audio' as const,
      slug,
      title: { ru: slug },
      source: 'upload' as const,
      mediaAssetId,
      ...(published
        ? {
            status: 'published' as const,
            publishedAt: day(-100),
            verifiedBy: teacher!.id,
            verifiedAt: T0,
          }
        : {}),
    });
    await db
      .insert(schema.contentItems)
      .values([audio('audio-pub', ready, true), audio('audio-draft', raw, false)]);
  });

  it('у опубликованного урока — готовый файл; черновик слушателю недоступен', async () => {
    expect(await lib.audioFile('audio-pub')).toMatchObject({
      key: expect.stringMatching(/^media\/.+\/listen\.m4a$/),
      published: true,
    });
    expect(await lib.audioFile('audio-draft')).toBeNull();
    expect(await lib.audioFile('v1')).toBeNull(); // урок YouTube — не наш файл
  });

  it('команде черновик виден для проверки, но только когда файл обработан', async () => {
    expect(await lib.audioFile('audio-draft', { preview: true })).toBeNull(); // ещё не обработан
    expect(await lib.audioFile('audio-pub', { preview: true })).toMatchObject({ published: true });
  });
});

describe('лента подкаста', () => {
  it('только свои готовые аудиоуроки; плейлист без своего аудио — не подкаст', async () => {
    await db
      .update(schema.mediaAssets)
      .set({ playbackBytes: 4321 })
      .where(eq(schema.mediaAssets.status, 'ready'));
    const all = await lib.podcast();
    expect(all?.items.map((i) => i.slug)).toEqual(['audio-pub']);
    expect(all?.items[0]).toMatchObject({ bytes: 4321 });
    expect(await lib.podcast('kniga')).toBeNull(); // плейлист YouTube
    expect(await lib.podcast('nope')).toBeNull();
    expect(await lib.hasPodcast('kniga')).toBe(false);
  });
});

describe('обложки Rutube и VK из базы', () => {
  it('только у опубликованного урока и только с серверов площадки', async () => {
    const [teacher] = await db
      .insert(schema.users)
      .values({ role: 'teacher' })
      .returning({ id: schema.users.id });
    const RT1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const RT2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const base = {
      type: 'lesson' as const,
      format: 'video' as const,
      title: { ru: 'Урок' },
    };
    const published = {
      status: 'published' as const,
      publishedAt: T0,
      verifiedBy: teacher!.id,
      verifiedAt: T0,
    };
    const rows = await db
      .insert(schema.contentItems)
      .values([
        {
          ...base,
          ...published,
          slug: 'rt-cover',
          source: 'rutube',
          externalId: RT1,
          thumbnailUrl: 'https://pic.rutubelist.ru/video/aa/bb.jpg',
        },
        {
          ...base,
          slug: 'rt-draft-cover',
          source: 'rutube',
          externalId: RT2,
          thumbnailUrl: 'https://pic.rutubelist.ru/video/cc/dd.jpg',
        },
        {
          ...base,
          ...published,
          slug: 'vk-evil-cover',
          source: 'vk',
          externalId: '-1_2',
          thumbnailUrl: 'https://evil.example/a.jpg',
        },
        {
          ...base,
          ...published,
          slug: 'vk-cover',
          source: 'vk',
          externalId: '-1_3',
          thumbnailUrl: 'https://sun9-1.userapi.com/impg/a.jpg',
        },
      ])
      .returning({ id: schema.contentItems.id });
    try {
      expect(await lib.externalThumbnail('rutube', RT1)).toBe(
        'https://pic.rutubelist.ru/video/aa/bb.jpg',
      );
      expect(await lib.externalThumbnail('rutube', RT2)).toBeNull(); // черновик
      expect(await lib.externalThumbnail('vk', '-1_2')).toBeNull(); // чужой адрес
      expect(await lib.externalThumbnail('vk', '-1_3')).toBe(
        'https://sun9-1.userapi.com/impg/a.jpg',
      );
      expect(await lib.externalThumbnail('vk', RT1)).toBeNull();
    } finally {
      for (const r of rows) {
        await db.delete(schema.contentItems).where(eq(schema.contentItems.id, r.id));
      }
    }
  });
});
