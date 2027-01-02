import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import { contentItems, featureFlags, siteSettings } from '../src/schema';
import { parseChannel } from '../src/seed/channel';
import { listProfiles, loadProfile } from '../src/seed/profile';
import { seed } from '../src/seed/seed';
import { NEUTRAL_SETTINGS, parseSiteSettings } from '../src/site-settings';
import { startTestDb } from './setup-db';

const PUBLIC = fileURLToPath(new URL('../../../apps/web/public', import.meta.url));

describe('файлы профилей', async () => {
  it.each(await listProfiles())('%s: схема верна, картинки на месте', async (key) => {
    const { settings } = await loadProfile(key);
    for (const file of [
      'mark.svg',
      'icon.svg',
      'icon-192.png',
      'icon-512.png',
      'icon-maskable-512.png',
      'apple-touch-icon.png',
    ]) {
      await expect(access(`${PUBLIC}${settings['site.assets']}/${file}`)).resolves.toBeUndefined();
    }
  });

  it('без SITE_PROFILE или с неизвестным именем — понятная ошибка со списком', async () => {
    await expect(loadProfile(undefined)).rejects.toThrow(/не задан.*demo/);
    await expect(loadProfile('../secrets')).rejects.toThrow(/нет\. Доступны/);
  });
});

describe('данные канала: аудиосерии Telegram', () => {
  const post = (n: number, extra: { post?: number; video?: string } = {}) => ({
    post: extra.post ?? 100 + n,
    n,
    title: `Урок ${n}`,
    date: '2024-01-01T10:00:00+03:00',
    ...(extra.video ? { video: extra.video } : {}),
  });
  const data = (...series: unknown[]) => ({
    source: 'https://www.youtube.com/@lectures',
    collected: '2026-12-23',
    playlists: [
      {
        id: 'PL1',
        title: 'Плейлист',
        count: 3,
        videos: [
          { id: 'AAAAAAAAAAA', title: 'Урок из плейлиста' },
          { id: 'SSSSSSSSSSS', title: 'Короткое', short: true },
          // без пометки short, но в разделе Shorts: сид делает его коротким роликом
          { id: 'KKKKKKKKKKK', title: 'Короткое без пометки' },
        ],
      },
    ],
    videos: [
      ['BBBBBBBBBBB', 'Ролик вне плейлистов', '10:00', '1 год назад'],
      // лежит и в плейлисте с пометкой short: это тоже короткий ролик
      ['SSSSSSSSSSS', 'Короткое', '0:40', '1 год назад'],
    ],
    shorts: [['KKKKKKKKKKK', 'Короткое без пометки']],
    telegram_audio: { index_post: 'https://t.me/lectures_channel/1', series },
  });
  const series = (start: number, posts: unknown[], channel = 'lectures_channel') => ({
    title: `Серия ${start}`,
    start: `https://t.me/${channel}/${start}`,
    posts,
  });

  it('верные данные читаются', () => {
    const parsed = parseChannel(
      data(
        series(101, [post(1), post(2, { video: 'AAAAAAAAAAA' })]),
        series(201, [post(1, { post: 201 })]),
      ),
    );
    expect(parsed.telegram_audio.series.map((s) => s.posts.length)).toEqual([2, 1]);
  });

  it('пост, номер в серии и ролик не повторяются, первый пост — начало серии', () => {
    // один пост в двух сериях
    expect(() => parseChannel(data(series(101, [post(1)]), series(101, [post(1)])))).toThrow(
      /повтор/,
    );
    expect(() =>
      parseChannel(data(series(101, [post(1)]), series(201, [post(1, { post: 101 })]))),
    ).toThrow(/повтор/);
    // два поста с одним номером в серии
    expect(() => parseChannel(data(series(101, [post(1), post(1, { post: 102 })])))).toThrow(
      /повтор/,
    );
    // один ролик — пара двум аудио
    expect(() =>
      parseChannel(
        data(series(101, [post(1, { video: 'AAAAAAAAAAA' }), post(2, { video: 'AAAAAAAAAAA' })])),
      ),
    ).toThrow(/повтор/);
    // ссылка на начало серии — не её первый пост
    expect(() => parseChannel(data(series(100, [post(1), post(2)])))).toThrow(/начал/);
  });

  it('ролик пары — урок сайта: из плейлиста или раздела «Видео», не Shorts', () => {
    expect(() =>
      parseChannel(data(series(101, [post(1, { video: 'BBBBBBBBBBB' })]))),
    ).not.toThrow();
    // опечатка в id ролика: иначе аудио молча потерялось бы
    expect(() => parseChannel(data(series(101, [post(1, { video: 'ZZZZZZZZZZZ' })])))).toThrow(
      /ролик/,
    );
    // Shorts — как их видит сид: с пометкой в плейлисте или из раздела Shorts
    expect(() => parseChannel(data(series(101, [post(1, { video: 'SSSSSSSSSSS' })])))).toThrow(
      /ролик/,
    );
    expect(() => parseChannel(data(series(101, [post(1, { video: 'KKKKKKKKKKK' })])))).toThrow(
      /ролик/,
    );
  });

  it('все серии — из одного канала: номера постов сид сверяет внутри канала', () => {
    expect(() =>
      parseChannel(
        data(series(101, [post(1)]), series(201, [post(1, { post: 201 })], 'other_channel')),
      ),
    ).toThrow(/другого канала/);
  });
});

describe('настройки сайта', () => {
  it('испорченное значение заменяется нейтральным, остальные читаются', () => {
    const invalid: string[] = [];
    const s = parseSiteSettings(
      [
        { key: 'site.palette', value: 'javascript:alert(1)' },
        { key: 'site.social', value: { youtube: 'javascript:alert(1)' } },
        { key: 'site.assets', value: 'https://evil.example' },
        { key: 'site.locales', value: { enabled: ['ar'], default: 'ru' } },
        { key: 'site.name', value: { ar: 'اسم' } },
        { key: 'episodes.new_badge_days', value: 3 },
        { key: 'toString', value: 1 },
      ],
      (key) => invalid.push(key),
    );
    expect(invalid).toEqual(['site.palette', 'site.social', 'site.assets', 'site.locales']);
    expect(s).toEqual({
      ...NEUTRAL_SETTINGS,
      'site.name': { ar: 'اسم' },
      'episodes.new_badge_days': 3,
    });
  });

  it('срок «новой серии» — целое число дней от 0 до 60', () => {
    for (const value of [-1, 61, 2.5, '7', null]) {
      const invalid: string[] = [];
      parseSiteSettings([{ key: 'episodes.new_badge_days', value }], (key) => invalid.push(key));
      expect(invalid).toEqual(['episodes.new_badge_days']);
    }
  });
});

describe('демо-профиль', () => {
  let db: Database;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
    await seed(db, await loadProfile('demo'));
  });
  afterAll(async () => stop?.());

  it('в базе только настройки демо, без материалов другого лектора', async () => {
    const settings = parseSiteSettings(await db.select().from(siteSettings));
    expect(settings).toEqual((await loadProfile('demo')).settings);
    expect(await db.select().from(contentItems)).toHaveLength(0);
  });

  it('профиль включает и выключает модули', async () => {
    const flags = await db.select().from(featureFlags);
    expect(flags.find((f) => f.key === 'quizzes')?.enabled).toBe(false);
    expect(flags.find((f) => f.key === 'polls')?.enabled).toBe(true);
  });

  it('повторный запуск не перезаписывает изменения из кабинета', async () => {
    await db
      .update(siteSettings)
      .set({ value: { ru: 'Новое имя' } })
      .where(eq(siteSettings.key, 'site.name'));
    await seed(db, await loadProfile('demo'));
    const settings = parseSiteSettings(await db.select().from(siteSettings));
    expect(settings['site.name']).toEqual({ ru: 'Новое имя' });
  });

  it('другой профиль поверх заполненной базы не накладывается', async () => {
    await expect(seed(db, await loadProfile('start'))).rejects.toThrow(
      /уже заполнена профилем «demo»/,
    );
    expect(await db.select().from(contentItems)).toHaveLength(0);
  });
});
