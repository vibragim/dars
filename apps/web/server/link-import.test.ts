import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, slugify, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createLinkImport, type LinkImport } from './link-import';
import { createStudio } from './studio';
import { refKey, type VideoRef } from './video-links';
import type { MetaResult, Resolved, VideoMeta } from './video-meta';

const { contentItems, collectionItems, collections, importLog, auditLog, users, sections } = schema;

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
let videosSection: string;
let shortsSection: string;
let playlistsSection: string;
let playlist: string;
let svc: LinkImport;
const clock = new Date('2026-12-20T10:00:00Z');

const RT = (c: string) => c.repeat(32);
const meta = (over: Partial<VideoMeta> = {}): VideoMeta => ({
  title: 'Урок',
  description: '',
  durationSec: 600,
  publishedAt: new Date('2025-01-10T08:00:00Z'),
  thumbnailUrl: null,
  partial: false,
  blockedInRu: false,
  ...over,
});

/** Площадки «в памяти»: ключ ролика → что они ответят. */
const remote = new Map<string, MetaResult>();
const asked: string[][] = [];
async function resolve(refs: readonly VideoRef[]): Promise<Resolved> {
  asked.push(refs.map(refKey));
  const results = new Map<string, MetaResult>();
  for (const r of refs) {
    results.set(refKey(r), remote.get(refKey(r)) ?? { ok: false, error: 'not_found' });
  }
  const hasYt = refs.some((r) => r.platform === 'youtube');
  return { results, youtube: hasYt ? { via: 'api', apiError: null } : null };
}

const yt = (n: number) => `yt${String(n).padStart(9, '0')}`; // 11 символов
const ytLink = (n: number) => `https://youtu.be/${yt(n)}`;

async function user(role: 'teacher' | 'editor') {
  const [u] = await db.insert(users).values({ role }).returning({ id: users.id });
  return u!.id;
}
async function section(key: 'playlists' | 'videos' | 'shorts', position: number) {
  const [s] = await db
    .insert(sections)
    .values({ key, kind: key, navKey: 'lectures', label: { ru: key }, position })
    .returning({ id: sections.id });
  return s!.id;
}
async function lesson(externalId: string) {
  const [row] = await db.select().from(contentItems).where(eq(contentItems.externalId, externalId));
  return row;
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  teacher = await user('teacher');
  editor = await user('editor');
  playlistsSection = await section('playlists', 0);
  videosSection = await section('videos', 1);
  shortsSection = await section('shorts', 2);
  svc = createLinkImport({ db, resolve, now: () => clock });

  const [col] = await db
    .insert(collections)
    .values({
      kind: 'playlist',
      sectionId: playlistsSection,
      slug: 'kniga',
      title: { ru: 'Книга' },
      status: 'published',
    })
    .returning({ id: collections.id });
  playlist = col!.id;

  // уже на сайте: урок в плейлисте, удалённый урок и урок с плеером Rutube
  const existing = await db
    .insert(contentItems)
    .values([
      {
        type: 'lesson',
        format: 'video',
        sectionId: playlistsSection,
        slug: 'old-1',
        title: { ru: 'Старый урок' },
        source: 'youtube',
        externalId: yt(900),
      },
      {
        type: 'lesson',
        format: 'video',
        slug: 'deleted-1',
        title: { ru: 'Удалённый' },
        source: 'youtube',
        externalId: yt(901),
        deletedAt: clock,
      },
      {
        type: 'lesson',
        format: 'video',
        slug: 'paired-1',
        title: { ru: 'Урок с плеером Rutube' },
        source: 'youtube',
        externalId: yt(902),
        embedUrl: `https://rutube.ru/play/embed/${RT('e')}/`,
      },
    ])
    .returning({ id: contentItems.id });
  await db
    .insert(collectionItems)
    .values({ collectionId: playlist, contentItemId: existing[0]!.id, position: 4 });
});
afterAll(async () => stop?.());
beforeEach(() => {
  remote.clear();
  asked.length = 0;
});

describe('проверка ссылок', () => {
  it('найденные, повторы, уже на сайте и понятные ошибки — по порядку ссылок', async () => {
    remote.set(`youtube:${yt(1)}`, { ok: true, meta: meta({ title: 'Урок 1' }) });
    remote.set(`rutube:${RT('a')}`, { ok: true, meta: meta({ title: 'Урок с Rutube' }) });
    remote.set('vk:-1_2', { ok: true, meta: meta({ title: null, partial: true }) });
    remote.set(`youtube:${yt(2)}`, { ok: false, error: 'private' });
    const r = await svc.preview(
      [
        ytLink(1),
        `https://rutube.ru/video/${RT('a')}/`,
        'https://vk.com/video-1_2',
        `https://www.youtube.com/watch?v=${yt(1)}&t=5`, // тот же ролик
        `https://youtu.be/${yt(900)}`, // уже на сайте
        `https://youtu.be/${yt(901)}`, // удалён на сайте
        `https://rutube.ru/video/${RT('e')}/`, // уже плеер другого урока
        ytLink(2),
        'https://www.youtube.com/playlist?list=PLabc',
        'просто текст',
      ].join('\n'),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.items.map((i) => [i.n, i.status])).toEqual([
      [1, 'ready'],
      [2, 'ready'],
      [3, 'ready'],
      [4, 'repeat'],
      [5, 'exists'],
      [6, 'exists'],
      [7, 'exists'],
      [8, 'error'],
      [9, 'error'],
      [10, 'error'],
    ]);
    expect(r.items[0]).toMatchObject({
      platform: 'youtube',
      short: false,
      title: 'Урок 1',
      durationSec: 600,
      publishedAt: '2025-01-10T08:00:00.000Z',
    });
    expect(r.items[0]).toMatchObject({ link: `https://www.youtube.com/watch?v=${yt(1)}` });
    expect(r.items[2]).toMatchObject({
      platform: 'vk',
      title: null,
      partial: true,
      link: 'https://vkvideo.ru/video-1_2',
    });
    expect(r.items[3]).toMatchObject({ of: 1 });
    expect(r.items[4]).toMatchObject({ lesson: { title: { ru: 'Старый урок' }, deleted: false } });
    expect(r.items[5]).toMatchObject({ lesson: { deleted: true } });
    expect(r.items[6]).toMatchObject({
      lesson: { title: { ru: 'Урок с плеером Rutube' }, player: true },
    });
    expect(r.items.slice(7).map((i) => (i.status === 'error' ? [i.error, i.link] : null))).toEqual([
      ['private', `https://www.youtube.com/watch?v=${yt(2)}`],
      ['youtube_playlist', null],
      ['not_link', null],
    ]);
    expect(r.youtube).toEqual({ via: 'api', apiError: null });
    // площадки спрашиваем только о новых роликах, каждый — один раз
    expect(asked).toEqual([
      [`youtube:${yt(1)}`, `rutube:${RT('a')}`, 'vk:-1_2', `youtube:${yt(2)}`],
    ]);
  });

  it('ролик удалённого урока стал плеером другого урока — ссылка на тот урок', async () => {
    await db.insert(contentItems).values([
      {
        type: 'lesson',
        format: 'video',
        slug: 'deleted-rutube',
        title: { ru: 'Удалённый урок Rutube' },
        source: 'rutube',
        externalId: RT('d'),
        embedUrl: `https://rutube.ru/play/embed/${RT('d')}/`,
        deletedAt: clock,
      },
    ]);
    const [active] = await db
      .insert(contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: 'player-rutube',
        title: { ru: 'Урок с этим плеером' },
        source: 'youtube',
        externalId: yt(1300),
        embedUrl: `https://rutube.ru/play/embed/${RT('d')}/`,
      })
      .returning({ id: contentItems.id });
    const r = await svc.preview(`https://rutube.ru/video/${RT('d')}/`);
    expect(r).toMatchObject({
      ok: true,
      items: [{ status: 'exists', lesson: { id: active!.id, player: true, deleted: false } }],
    });
  });

  it('пустое поле и больше 50 ссылок', async () => {
    expect(await svc.preview('  \n ')).toEqual({ ok: false, error: 'empty' });
    const many = Array.from({ length: 51 }, (_, i) => ytLink(i)).join('\n');
    expect(await svc.preview(many)).toEqual({ ok: false, error: 'too_many' });
    expect(asked).toEqual([]);
  });

  it('вставленный текст в ответе укорочен', async () => {
    const r = await svc.preview(`https://evil.example/${'x'.repeat(500)}`);
    if (!r.ok) throw new Error(r.error);
    expect(r.items[0]!.input.length).toBeLessThanOrEqual(200);
  });
});

describe('добавление черновиков', () => {
  it('в «Видео»: черновик со всеми данными ролика, Shorts — в свой раздел, журнал и аудит', async () => {
    remote.set(`youtube:${yt(10)}`, {
      ok: true,
      meta: meta({ title: '  Урок 10  ', description: 'Описание', durationSec: 725 }),
    });
    remote.set(`youtube:${yt(11)}`, { ok: true, meta: meta({ title: 'Короткое' }) });
    remote.set(`rutube:${RT('b')}`, {
      ok: true,
      meta: meta({
        title: 'Урок с Rutube',
        thumbnailUrl: 'https://pic.rutubelist.ru/video/a.jpg',
        publishedAt: new Date('2030-01-01T00:00:00Z'), // часы площадки впереди
      }),
    });
    const r = await svc.run(
      { userId: editor },
      {
        items: [
          { link: ytLink(10) },
          { link: `https://youtube.com/shorts/${yt(11)}` },
          { link: `https://rutube.ru/video/${RT('b')}/` },
        ],
        target: { kind: 'videos' },
      },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.added.map((a) => a.n)).toEqual([1, 2, 3]);
    expect(r.failed).toEqual([]);

    const a = await lesson(yt(10));
    expect(a).toMatchObject({
      type: 'lesson',
      format: 'video',
      status: 'draft',
      sectionId: videosSection,
      title: { ru: 'Урок 10' },
      description: { ru: 'Описание' },
      durationSec: 725,
      publishedAt: new Date('2025-01-10T08:00:00Z'),
      source: 'youtube',
      externalUrl: `https://www.youtube.com/watch?v=${yt(10)}`,
      embedUrl: null,
      thumbnailUrl: `https://i.ytimg.com/vi/${yt(10)}/hqdefault.jpg`,
      createdBy: editor,
      verifiedBy: null,
    });
    expect(a!.slug).toMatch(new RegExp(`^urok-10-${yt(10)}$`));
    expect(await lesson(yt(11))).toMatchObject({ type: 'short', sectionId: shortsSection });
    expect(await lesson(RT('b'))).toMatchObject({
      source: 'rutube',
      embedUrl: `https://rutube.ru/play/embed/${RT('b')}/`,
      externalUrl: `https://rutube.ru/video/${RT('b')}/`,
      thumbnailUrl: 'https://pic.rutubelist.ru/video/a.jpg',
      publishedAt: clock, // не позже «сейчас»
    });

    const log = await db
      .select()
      .from(importLog)
      .where(and(eq(importLog.origin, 'links'), eq(importLog.code, 'link_added')));
    expect(log.map((l) => l.detail).sort()).toEqual(['Короткое', 'Урок 10', 'Урок с Rutube']);
    expect(log.every((l) => l.level === 'info' && l.ruleId === null && l.contentItemId)).toBe(true);
    const audits = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'import.link.draft'), eq(auditLog.entityId, a!.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actorId).toBe(editor);
  });

  it('в плейлист: в конец, в порядке ссылок; Shorts в плейлист не попадают', async () => {
    remote.set(`youtube:${yt(20)}`, { ok: true, meta: meta({ title: 'Серия 20' }) });
    remote.set(`youtube:${yt(21)}`, { ok: true, meta: meta({ title: 'Серия 21' }) });
    remote.set(`youtube:${yt(22)}`, { ok: true, meta: meta({ title: 'Короткое 22' }) });
    const r = await svc.run(
      { userId: teacher },
      {
        items: [
          { link: ytLink(21) },
          { link: ytLink(20) },
          { link: `https://youtube.com/shorts/${yt(22)}` },
        ],
        target: { kind: 'playlist', collectionId: playlist },
      },
    );
    if (!r.ok) throw new Error(r.error);
    const members = await db
      .select({ externalId: contentItems.externalId, position: collectionItems.position })
      .from(collectionItems)
      .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
      .where(eq(collectionItems.collectionId, playlist))
      .orderBy(collectionItems.position);
    expect(members).toEqual([
      { externalId: yt(900), position: 4 },
      { externalId: yt(21), position: 5 },
      { externalId: yt(20), position: 6 },
    ]);
    expect(await lesson(yt(21))).toMatchObject({ sectionId: playlistsSection, status: 'draft' });
    expect(await lesson(yt(22))).toMatchObject({ type: 'short', sectionId: shortsSection });
  });

  it('без названия (VK не отдал) — нужно вписать; вписанное название сохраняется', async () => {
    remote.set('vk:-5_6', { ok: true, meta: meta({ title: null, partial: true }) });
    remote.set('vk:-5_7', { ok: true, meta: meta({ title: null, partial: true }) });
    const r = await svc.run(
      { userId: editor },
      {
        items: [
          { link: 'https://vkvideo.ru/video-5_6' },
          { link: 'https://vk.com/video_ext.php?oid=-5&id=7&hash=abc', title: '  Урок из VK  ' },
        ],
        target: { kind: 'videos' },
      },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.failed).toEqual([
      { n: 1, input: 'https://vkvideo.ru/video-5_6', error: 'title_required' },
    ]);
    expect(await lesson('-5_6')).toBeUndefined();
    expect(await lesson('-5_7')).toMatchObject({
      source: 'vk',
      title: { ru: 'Урок из VK' },
      embedUrl: 'https://vkvideo.ru/video_ext.php?oid=-5&id=7&hash=abc',
    });
  });

  it('вписанное в проверке название важнее названия с площадки', async () => {
    remote.set(`youtube:${yt(30)}`, { ok: true, meta: meta({ title: 'Урок 30 | Канал' }) });
    const r = await svc.run(
      { userId: editor },
      { items: [{ link: ytLink(30), title: ' Урок 30 ' }], target: { kind: 'videos' } },
    );
    if (!r.ok) throw new Error(r.error);
    expect(await lesson(yt(30))).toMatchObject({ title: { ru: 'Урок 30' } });
  });

  it('20 ссылок, из них 2 битые → 18 черновиков и 2 понятные ошибки', async () => {
    const links = Array.from({ length: 18 }, (_, i) => ytLink(100 + i));
    for (const [i, l] of links.entries()) {
      void l;
      remote.set(`youtube:${yt(100 + i)}`, { ok: true, meta: meta({ title: `Урок ${100 + i}` }) });
    }
    links.splice(5, 0, ytLink(199)); // удалён на YouTube — площадка ответит «не найден»
    links.splice(12, 0, 'https://dzen.ru/video/watch/abc'); // чужой сайт
    const before = await db.$count(contentItems);
    const r = await svc.run(
      { userId: editor },
      { items: links.map((link) => ({ link })), target: { kind: 'videos' } },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.added).toHaveLength(18);
    expect(r.failed).toEqual([
      { n: 6, input: ytLink(199), error: 'not_found' },
      { n: 13, input: 'https://dzen.ru/video/watch/abc', error: 'unsupported_site' },
    ]);
    expect((await db.$count(contentItems)) - before).toBe(18);
    const errors = await db
      .select()
      .from(importLog)
      .where(and(eq(importLog.origin, 'links'), eq(importLog.level, 'error')));
    expect(errors.map((e) => [e.code, e.detail])).toEqual(
      expect.arrayContaining([
        ['not_found', `https://www.youtube.com/watch?v=${yt(199)}`],
        ['unsupported_site', 'dzen.ru'], // от чужой ссылки в журнале только сайт
      ]),
    );

    // повторный импорт тех же ссылок ничего не дублирует
    const again = await svc.run(
      { userId: editor },
      { items: links.map((link) => ({ link })), target: { kind: 'videos' } },
    );
    if (!again.ok) throw new Error(again.error);
    expect(again.added).toEqual([]);
    expect(again.skipped).toHaveLength(18);
    expect((await db.$count(contentItems)) - before).toBe(18);
  });

  it('два импорта одновременно — без дублей и без одинаковых мест в плейлисте', async () => {
    const numbers = [300, 301, 302, 303, 304, 305, 306, 307];
    for (const n of numbers) {
      remote.set(`youtube:${yt(n)}`, { ok: true, meta: meta({ title: `Урок ${n}` }) });
    }
    const target = { kind: 'playlist' as const, collectionId: playlist };
    // списки пересекаются: 304 и 305 есть в обоих
    const first = numbers.slice(0, 6).map((n) => ({ link: ytLink(n) }));
    const second = numbers.slice(4).map((n) => ({ link: ytLink(n) }));
    const [a, b] = await Promise.all([
      svc.run({ userId: editor }, { items: first, target }),
      svc.run({ userId: teacher }, { items: second, target }),
    ]);
    if (!a.ok || !b.ok) throw new Error('run failed');
    expect(a.added.length + b.added.length).toBe(8);
    expect([...a.failed, ...b.failed]).toEqual([]);
    const rows = await db
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(inArray(contentItems.externalId, numbers.map(yt)));
    expect(rows).toHaveLength(8);
    const positions = await db
      .select({ position: collectionItems.position })
      .from(collectionItems)
      .where(eq(collectionItems.collectionId, playlist));
    expect(new Set(positions.map((p) => p.position)).size).toBe(positions.length);
  });

  it('адрес урока занят — берётся другой, урок добавляется', async () => {
    remote.set(`youtube:${yt(400)}`, { ok: true, meta: meta({ title: 'Занятый адрес' }) });
    const taken = `${slugify('Занятый адрес')}-${yt(400)}`;
    await db.insert(contentItems).values({
      type: 'lesson',
      format: 'audio',
      slug: taken,
      title: { ru: 'Другой урок' },
    });
    const r = await svc.run(
      { userId: editor },
      { items: [{ link: ytLink(400) }], target: { kind: 'videos' } },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.added).toHaveLength(1);
    expect((await lesson(yt(400)))!.slug).not.toBe(taken);
  });

  it('длинные название и описание обрезаются', async () => {
    remote.set(`youtube:${yt(500)}`, {
      ok: true,
      meta: meta({ title: 'а'.repeat(400), description: 'б'.repeat(6000) }),
    });
    const r = await svc.run(
      { userId: editor },
      { items: [{ link: ytLink(500) }], target: { kind: 'videos' } },
    );
    if (!r.ok) throw new Error(r.error);
    const row = await lesson(yt(500));
    expect((row!.title as { ru: string }).ru).toHaveLength(300);
    expect((row!.description as { ru: string }).ru).toHaveLength(5000);
  });

  it('эмодзи на границе обрезки не ломает добавление (VK и Rutube отдают длинные описания)', async () => {
    remote.set(`youtube:${yt(501)}`, {
      ok: true,
      meta: meta({
        title: `${'а'.repeat(299)}🕌 конец`,
        description: `${'б'.repeat(4999)}📖 конец`,
      }),
    });
    const r = await svc.run(
      { userId: editor },
      { items: [{ link: ytLink(501) }], target: { kind: 'videos' } },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.failed).toEqual([]);
    expect(r.added.map((a) => a.n)).toEqual([1]);
    const row = await lesson(yt(501));
    expect((row!.title as { ru: string }).ru).toBe(`${'а'.repeat(299)}🕌`);
    expect((row!.description as { ru: string }).ru).toBe(`${'б'.repeat(4999)}📖`);
  });

  it('плейлист не найден или удалён', async () => {
    const [gone] = await db
      .insert(collections)
      .values({ kind: 'playlist', slug: 'gone', title: { ru: 'Удалён' }, deletedAt: clock })
      .returning({ id: collections.id });
    for (const collectionId of [gone!.id, crypto.randomUUID()]) {
      expect(
        await svc.run(
          { userId: editor },
          { items: [{ link: ytLink(600) }], target: { kind: 'playlist', collectionId } },
        ),
      ).toEqual({ ok: false, error: 'collection_not_found' });
    }
    expect(asked).toEqual([]);
  });

  it('ошибки из проверки только пишутся в журнал: не добавляются, даже если ролик уже открылся', async () => {
    remote.set(`youtube:${yt(1100)}`, { ok: true, meta: meta({ title: 'Выбранный' }) });
    // в проверке был закрыт, теперь открылся — но человек его не выбирал
    remote.set(`youtube:${yt(1101)}`, { ok: true, meta: meta({ title: 'Открылся' }) });
    const before = await db.$count(contentItems);
    const r = await svc.run(
      { userId: editor },
      {
        items: [{ link: ytLink(1100) }],
        report: [ytLink(1101), ytLink(1102), 'https://dzen.ru/video/watch/xyz', 'просто текст'],
        target: { kind: 'videos' },
      },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.added.map((a) => a.title)).toEqual(['Выбранный']);
    expect(r.failed).toEqual([
      { n: 3, input: ytLink(1102), error: 'not_found' },
      { n: 4, input: 'https://dzen.ru/video/watch/xyz', error: 'unsupported_site' },
    ]);
    expect((await db.$count(contentItems)) - before).toBe(1);
    expect(await lesson(yt(1101))).toBeUndefined();
    const logged = await db
      .select({ key: importLog.externalId, code: importLog.code, detail: importLog.detail })
      .from(importLog)
      .where(inArray(importLog.externalId, [`youtube:${yt(1101)}`, `youtube:${yt(1102)}`]));
    expect(logged).toEqual([
      {
        key: `youtube:${yt(1102)}`,
        code: 'not_found',
        detail: `https://www.youtube.com/watch?v=${yt(1102)}`,
      },
    ]);
  });

  it('ключ закрытого ролика Rutube в журнал не попадает', async () => {
    const r = await svc.run(
      { userId: editor },
      {
        items: [{ link: `https://rutube.ru/video/private/${RT('7')}/?p=PRIVATE1` }],
        target: { kind: 'videos' },
      },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.failed.map((f) => f.error)).toEqual(['not_found']);
    const entries = await db
      .select()
      .from(importLog)
      .where(eq(importLog.externalId, `rutube:${RT('7')}`));
    expect(entries.map((e) => e.detail)).toEqual([`https://rutube.ru/video/${RT('7')}/`]);
    expect(JSON.stringify(entries)).not.toContain('PRIVATE1');
  });

  it('урок удалили насовсем: по ссылке ролик добавляется новым уроком, раньше — нет', async () => {
    const day = 86_400_000;
    const [old] = await db
      .insert(contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: `urok-1777-${yt(1777)}`,
        title: { ru: 'Урок 1777' },
        source: 'youtube',
        externalId: yt(1777),
        deletedAt: new Date(clock.getTime() - 29 * day),
      })
      .returning({ id: contentItems.id });
    remote.set(`youtube:${yt(1777)}`, { ok: true, meta: meta({ title: 'Урок 1777' }) });
    const add = () =>
      svc.run({ userId: editor }, { items: [{ link: ytLink(1777) }], target: { kind: 'videos' } });
    // ещё лежит в корзине: его можно вернуть оттуда
    expect(await add()).toMatchObject({ added: [], skipped: [{ status: 'exists' }] });
    await db
      .update(contentItems)
      .set({ deletedAt: new Date(clock.getTime() - 30 * day) })
      .where(eq(contentItems.id, old!.id));
    expect(await svc.preview(ytLink(1777))).toMatchObject({ items: [{ status: 'ready' }] });
    // две вкладки сразу: урок один
    const both = await Promise.all([add(), add()]);
    expect(both.flatMap((r) => (r.ok ? r.added : []))).toHaveLength(1);
    const now = await lesson(yt(1777));
    expect(now).toMatchObject({ status: 'draft', deletedAt: null });
    expect(now!.id).not.toBe(old!.id);
  });

  it('плейлист удалили во время добавления — черновики в него не попадают', async () => {
    const [col] = await db
      .insert(collections)
      .values({
        kind: 'playlist',
        sectionId: playlistsSection,
        slug: 'vremennyi',
        title: { ru: 'Временный' },
      })
      .returning({ id: collections.id });
    remote.set(`youtube:${yt(1110)}`, { ok: true, meta: meta({ title: 'Урок 1110' }) });
    // площадку спрашивают уже после проверки плейлиста — в этот момент его и удаляют
    const racing = createLinkImport({
      db,
      now: () => clock,
      resolve: async (refs) => {
        await db.update(collections).set({ deletedAt: clock }).where(eq(collections.id, col!.id));
        return resolve(refs);
      },
    });
    const r = await racing.run(
      { userId: editor },
      { items: [{ link: ytLink(1110) }], target: { kind: 'playlist', collectionId: col!.id } },
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.added).toEqual([]);
    expect(r.failed).toEqual([{ n: 1, input: ytLink(1110), error: 'collection_not_found' }]);
    expect(await lesson(yt(1110))).toBeUndefined();
  });

  it('записей для журнала не больше 100, роликов вместе с ними — не больше 50', async () => {
    const one = [{ link: ytLink(1120) }];
    const lines = Array.from({ length: 101 }, () => 'просто текст');
    expect(
      await svc.run({ userId: editor }, { items: one, report: lines, target: { kind: 'videos' } }),
    ).toEqual({ ok: false, error: 'too_many' });
    const links = Array.from({ length: 50 }, (_, i) => ytLink(1130 + i));
    expect(
      await svc.run({ userId: editor }, { items: one, report: links, target: { kind: 'videos' } }),
    ).toEqual({ ok: false, error: 'too_many' });
    expect(asked).toEqual([]);
  });

  it('пустой список и больше 50', async () => {
    expect(await svc.run({ userId: editor }, { items: [], target: { kind: 'videos' } })).toEqual({
      ok: false,
      error: 'empty',
    });
    const many = Array.from({ length: 51 }, (_, i) => ({ link: ytLink(700 + i) }));
    expect(await svc.run({ userId: editor }, { items: many, target: { kind: 'videos' } })).toEqual({
      ok: false,
      error: 'too_many',
    });
  });
});

describe('один ролик — один урок, даже если действия идут одновременно', () => {
  /** Сколько запросов к БД сейчас ждут блокировку. */
  async function waiting(): Promise<number> {
    const r = await db.execute(sql`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`);
    return (r.rows[0] as { n: number }).n;
  }
  async function until(check: () => Promise<boolean>) {
    for (let i = 0; i < 400; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('не дождались');
  }
  /**
   * Запускает два действия так, что оба проходят свои проверки до того, как
   * другое запишет результат: запись в журнал аудита задержана, пока оба не
   * дойдут до блокировки. Так гонка повторяется каждый раз, а не изредка.
   */
  async function together<A, B>(a: () => Promise<A>, b: () => Promise<B>): Promise<[A, B]> {
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${auditLog} IN EXCLUSIVE MODE`);
      locked();
      await released;
    });
    await holding;
    const both = Promise.all([a(), b()]);
    await until(async () => (await waiting()) >= 2);
    release();
    await holder;
    return both;
  }
  /** Сколько раз ролик Rutube есть на сайте: отдельным уроком или плеером. */
  async function copies(id: string): Promise<number> {
    return db.$count(
      contentItems,
      sql`${contentItems.deletedAt} IS NULL AND ((${contentItems.source} = 'rutube' AND ${contentItems.externalId} = ${id}) OR ${contentItems.embedUrl} LIKE ${`%/play/embed/${id}/%`})`,
    );
  }
  async function youtubeLesson(n: number): Promise<string> {
    const [row] = await db
      .insert(contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: `race-${n}`,
        title: { ru: `Урок ${n}` },
        source: 'youtube',
        externalId: yt(n),
      })
      .returning({ id: contentItems.id });
    return row!.id;
  }
  const studio = () => createStudio(db, { now: () => clock, resolve });
  const asTeacher = () => ({ userId: teacher, canPublish: true });

  it('импорт ролика и тот же ролик плеером другого урока', async () => {
    const id = RT('6');
    remote.set(`rutube:${id}`, { ok: true, meta: meta({ title: 'Ролик Rutube' }) });
    const lessonId = await youtubeLesson(1200);
    const [imported, edited] = await together(
      () =>
        svc.run(
          { userId: editor },
          { items: [{ link: `https://rutube.ru/video/${id}/` }], target: { kind: 'videos' } },
        ),
      () => studio().update(asTeacher(), lessonId, { player: `https://rutube.ru/video/${id}/` }),
    );
    if (!imported.ok) throw new Error(imported.error);
    const winners = imported.added.length + (edited.ok ? 1 : 0);
    expect(winners).toBe(1);
    if (edited.ok) expect(imported.skipped).toMatchObject([{ n: 1, status: 'exists' }]);
    else expect(edited).toMatchObject({ ok: false, error: 'player_in_use' });
    expect(await copies(id)).toBe(1);
  });

  it('один ролик плеером двух уроков сразу', async () => {
    const id = RT('9');
    remote.set(`rutube:${id}`, { ok: true, meta: meta({ title: 'Ролик Rutube' }) });
    const first = await youtubeLesson(1210);
    const second = await youtubeLesson(1211);
    const player = `https://rutube.ru/video/${id}/`;
    const results = await together(
      () => studio().update(asTeacher(), first, { player }),
      () => studio().update(asTeacher(), second, { player }),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toMatchObject([{ error: 'player_in_use' }]);
    expect(await copies(id)).toBe(1);
  });
});
