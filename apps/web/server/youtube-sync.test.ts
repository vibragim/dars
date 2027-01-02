import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createLibrary } from './library';
import { createPlaylistEditor } from './playlist-editor';
import { createStudio } from './studio';
import { createTrash } from './trash';
import type { PlaylistResult, PlaylistVideo } from './youtube';
import {
  cleanTemplate,
  createYoutubeSync,
  numberSlot,
  releaseSlot,
  SYNC_INTERVAL_MS,
  type YoutubeSync,
} from './youtube-sync';

const { importRules, importLog, contentItems, collectionItems, collections, users } = schema;

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
let playlistsSection: string;
let videosSection: string;

/** Плейлисты YouTube «в памяти»: тест меняет их и смотрит, что сделает синхронизация. */
const remote = new Map<string, PlaylistResult>();
let clock = new Date('2026-12-20T10:00:00Z');
let sync: YoutubeSync;

const v = (
  id: string,
  title: string,
  position: number | null,
  published = '2026-01-10',
): PlaylistVideo => ({
  videoId: id.padEnd(11, '_').slice(0, 11),
  title,
  description: `Описание: ${title}`,
  publishedAt: new Date(`${published}T08:00:00Z`),
  position,
  durationSec: 600 + (position ?? 0),
});
const api = (videos: PlaylistVideo[], title = 'Книга'): PlaylistResult => ({
  ok: true,
  via: 'api',
  title,
  videos,
  complete: true,
  tailHidden: false,
});
const rss = (videos: PlaylistVideo[], extra: Partial<PlaylistResult & { ok: true }> = {}) =>
  ({
    ok: true,
    via: 'rss',
    title: null,
    videos,
    complete: false,
    tailHidden: false,
    ...extra,
  }) as PlaylistResult;

async function user(role: 'teacher' | 'editor') {
  const [u] = await db.insert(users).values({ role }).returning({ id: users.id });
  return u!.id;
}
async function section(key: 'playlists' | 'videos', position: number) {
  const [s] = await db
    .insert(schema.sections)
    .values({ key, kind: key, navKey: 'lectures', label: { ru: key }, position })
    .returning({ id: schema.sections.id });
  return s!.id;
}
async function lessonsOf(collectionId: string) {
  return db
    .select({
      videoId: contentItems.externalId,
      title: contentItems.title,
      status: contentItems.status,
      position: collectionItems.position,
      publishedAt: contentItems.publishedAt,
      verifiedBy: contentItems.verifiedBy,
      sectionId: contentItems.sectionId,
      durationSec: contentItems.durationSec,
    })
    .from(collectionItems)
    .innerJoin(contentItems, eq(contentItems.id, collectionItems.contentItemId))
    .where(eq(collectionItems.collectionId, collectionId))
    .orderBy(collectionItems.position);
}
async function journal(ruleId: string) {
  return db
    .select({ level: importLog.level, code: importLog.code, externalId: importLog.externalId })
    .from(importLog)
    .where(eq(importLog.ruleId, ruleId))
    .orderBy(importLog.createdAt);
}
const tick = (ms = SYNC_INTERVAL_MS) => {
  clock = new Date(clock.getTime() + ms);
};

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  teacher = await user('teacher');
  editor = await user('editor');
  playlistsSection = await section('playlists', 1);
  videosSection = await section('videos', 2);
  sync = createYoutubeSync({
    db,
    now: () => clock,
    fetchPlaylist: async (id) => remote.get(id) ?? { ok: false, error: 'not_found' },
  });
});
afterAll(async () => stop?.());
beforeEach(() => remote.clear());

const asTeacher = () => ({ userId: teacher, canPublish: true });
const asEditor = () => ({ userId: editor, canPublish: false });

describe('образец номера', () => {
  it('хранится без лишних пробелов; без одного числа не принимается', () => {
    expect(cleanTemplate('  Урок   1 ')).toBe('Урок 1');
    expect(cleanTemplate('1-ра дакъа')).toBe('1-ра дакъа');
    expect(cleanTemplate('')).toBeNull();
    expect(cleanTemplate(null)).toBeNull();
    for (const bad of ['(', 'Урок', '12', 'Урок 1 из 2', `${'а'.repeat(61)}1`]) {
      expect(cleanTemplate(bad), bad).toBeUndefined();
    }
  });
});

describe('место новой серии', () => {
  const m = (externalId: string, position: number, title = externalId) => ({
    contentItemId: `item-${externalId}`,
    position,
    source: 'youtube',
    externalId,
    title: { ru: title },
  });

  it('по дате: новая серия — в конец, даже если порядок на сайте не совпадает с датами', () => {
    // на сайте по номерам, а «Урок 2» перезалит позже «Урок 3»
    const members = [m('e1', 0), m('e2', 1), m('e3', 2), m('own', 3)];
    expect(releaseSlot(members, ['e1', 'e3', 'e2', 'e4'], 3)).toBe(4);
    // старый ролик, добавленный позже, — сразу после ближайшего более раннего
    expect(releaseSlot(members, ['e1', 'old', 'e3', 'e2'], 1)).toBe(1);
    // раньше всех — перед ближайшим более поздним
    expect(releaseSlot([m('e2', 5), m('e3', 6)], ['first', 'e2', 'e3'], 0)).toBe(5);
    // в плейлисте сайта нет роликов этого плейлиста — в конец
    expect(releaseSlot([m('x', 0)], ['a', 'b'], 0)).toBe(1);
    expect(releaseSlot([], ['a'], 0)).toBe(0);
  });

  it('по номеру: после последнего урока с номером не больше, иначе перед первым большим', () => {
    const members = [
      m('a', 0, 'Вступление'),
      m('b', 1, 'Урок 1'),
      m('c', 2, 'Урок 2'),
      m('d', 3, 'Урок 10'),
    ];
    expect(numberSlot(members, 3, null, 'ru')).toBe(3);
    expect(numberSlot(members, 2, null, 'ru')).toBe(3); // вторая часть второго урока — после него
    expect(numberSlot(members, 0, null, 'ru')).toBe(1);
    expect(numberSlot(members, 11, null, 'ru')).toBe(4);
    expect(numberSlot([m('a', 0, 'Вступление')], 1, null, 'ru')).toBeNull();
    expect(numberSlot([m('a', 0, 'Тафсир (4)')], 5, '(1)', 'ru')).toBe(1);
  });
});

describe('правила синхронизации', () => {
  it('проверяют ссылку, шаблон номера и право публиковать сразу', async () => {
    const base = { collectionId: null, title: 'Книга', numbering: 'release' as const };
    expect(
      await sync.createRule(asTeacher(), {
        ...base,
        playlist: 'https://evil.example/?list=PLx',
        publishMode: 'draft',
      }),
    ).toEqual({ ok: false, error: 'bad_playlist' });
    expect(
      await sync.createRule(asTeacher(), {
        ...base,
        playlist: 'PLpattern',
        numbering: 'title',
        numberTemplate: '(',
        publishMode: 'draft',
      }),
    ).toEqual({ ok: false, error: 'bad_template' });
    // редактор не может включить «сразу публиковать» — ни через сервис, ни мимо него (триггер)
    expect(
      await sync.createRule(asEditor(), {
        ...base,
        playlist: 'PLeditorPub',
        publishMode: 'publish',
      }),
    ).toEqual({ ok: false, error: 'publish_needs_teacher' });
    await expect(
      sync.createRule(
        { userId: editor, canPublish: true },
        { ...base, playlist: 'PLsneaky', publishMode: 'publish' },
      ),
    ).rejects.toThrow();
    expect(
      await sync.createRule(asTeacher(), {
        ...base,
        title: ' ',
        playlist: 'PLnoTitle',
        publishMode: 'draft',
      }),
    ).toEqual({
      ok: false,
      error: 'title_required',
    });
    expect(
      await sync.createRule(asTeacher(), {
        ...base,
        collectionId: crypto.randomUUID(),
        playlist: 'PLnoCol',
        publishMode: 'draft',
      }),
    ).toEqual({ ok: false, error: 'collection_not_found' });
  });

  it('находит плейлист сайта с тем же id YouTube, не создаёт второй и не дублирует правило', async () => {
    const [col] = await db
      .insert(collections)
      .values({
        kind: 'playlist',
        sectionId: playlistsSection,
        slug: 'seeded',
        title: { ru: 'Из сидов' },
        externalSource: 'youtube',
        externalId: 'PLseeded',
        status: 'published',
      })
      .returning({ id: collections.id });
    const input = {
      playlist: 'https://www.youtube.com/playlist?list=PLseeded',
      collectionId: null,
      numbering: 'release' as const,
      publishMode: 'publish' as const,
    };
    const r = await sync.createRule(asTeacher(), input);
    expect(r).toMatchObject({ ok: true, collectionId: col!.id });
    expect(await sync.createRule(asTeacher(), input)).toEqual({ ok: false, error: 'rule_exists' });
  });

  it('одно правило из двух вкладок сразу: одно создаётся, второе — «уже есть», без ошибки сервера', async () => {
    const input = {
      playlist: 'PLtwice',
      collectionId: null,
      title: 'Дважды',
      numbering: 'release' as const,
      publishMode: 'draft' as const,
    };
    const results = await Promise.all([
      sync.createRule(asTeacher(), input),
      sync.createRule(asTeacher(), input),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: 'rule_exists' }]);
  });

  it('плейлист сайта для этого плейлиста YouTube был удалён — создаётся новый, без ошибки', async () => {
    await db.insert(collections).values({
      kind: 'playlist',
      slug: 'deleted-before',
      title: { ru: 'Удалённый' },
      externalSource: 'youtube',
      externalId: 'PLwasDeleted',
      status: 'published',
      deletedAt: clock,
    });
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLwasDeleted',
      collectionId: null,
      title: 'Заново',
      numbering: 'title',
      numberTemplate: ' Урок  1 ',
      publishMode: 'draft',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [created] = await db.select().from(collections).where(eq(collections.id, r.collectionId));
    expect(created).toMatchObject({
      title: { ru: 'Заново' },
      status: 'published',
      deletedAt: null,
      // id плейлиста YouTube переходит к новому плейлисту сайта, иначе его не найдут
      externalSource: 'youtube',
      externalId: 'PLwasDeleted',
    });
    const [old] = await db
      .select({ externalId: collections.externalId })
      .from(collections)
      .where(eq(collections.slug, 'deleted-before'));
    expect(old!.externalId).toBeNull();
    const [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule!.numberTemplate).toBe('Урок 1');
    const [entry] = await db
      .select({ after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.entity, 'import_rule'), eq(schema.auditLog.entityId, r.id)));
    expect(entry!.after).toMatchObject({
      createdCollection: 'Заново',
      numbering: 'title',
      numberTemplate: 'Урок 1',
      publishMode: 'draft',
    });
    // связь удалили и создали снова — тот же плейлист сайта, а не ещё один
    expect(await sync.deleteRule(asTeacher(), r.id)).toBe(true);
    remote.set('PLwasDeleted', api([v('wd1', 'Урок 1', 0)]));
    const again = await sync.preview('PLwasDeleted');
    expect(again.ok && again.collection?.id).toBe(r.collectionId);
    const r2 = await sync.createRule(asTeacher(), {
      playlist: 'PLwasDeleted',
      collectionId: null,
      title: 'Ещё раз',
      numbering: 'release',
      publishMode: 'draft',
    });
    expect(r2).toMatchObject({ ok: true, collectionId: r.collectionId });
  });
});

describe('решения команды сильнее синхронизации', () => {
  const connect = (playlist: string, title: string) =>
    sync.createRule(asTeacher(), {
      playlist,
      collectionId: null,
      title,
      numbering: 'title',
      numberTemplate: 'Урок 1',
      publishMode: 'publish',
    });
  const ids = async (collectionId: string) =>
    (await lessonsOf(collectionId)).map((l) => l.videoId?.replace(/_+$/, ''));

  it('урок, убранный из плейлиста, не возвращается, пока его не добавят сами', async () => {
    remote.set('PLremoved', api([v('rm1', 'Урок 1', 0), v('rm2', 'Урок 2', 1)]));
    const r = await connect('PLremoved', 'Убранные');
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    expect(await ids(r.collectionId)).toEqual(['rm1', 'rm2']);
    const editors = createPlaylistEditor(db, null);
    const [lesson] = await db
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(eq(contentItems.externalId, 'rm1________'));
    // убрали по ошибке: возвращается на прежнее место, и синхронизация его снова ведёт
    const first = await editors.removeItem(teacher, r.collectionId, lesson!.id);
    if (!first.ok) throw new Error(first.error);
    expect(await ids(r.collectionId)).toEqual(['rm2']);
    const back = () => editors.restoreItem(teacher, r.collectionId, lesson!.id, first.position);
    expect(await back()).toEqual({ ok: true });
    expect(await back()).toEqual({ ok: true }); // второе нажатие ничего не удваивает
    expect(await ids(r.collectionId)).toEqual(['rm1', 'rm2']);
    expect(await db.$count(schema.collectionExclusions)).toBe(0);
    expect((await editors.removeItem(teacher, r.collectionId, lesson!.id)).ok).toBe(true);
    remote.set(
      'PLremoved',
      api([v('rm1', 'Урок 1', 0), v('rm2', 'Урок 2', 1), v('rm3', 'Урок 3', 2)]),
    );
    tick();
    await sync.runDue();
    expect(await ids(r.collectionId)).toEqual(['rm2', 'rm3']);
    // добавили сами: отметка снята, дальше урок ведёт себя как обычно
    expect(await editors.addItems(teacher, r.collectionId, [lesson!.id])).toMatchObject({
      ok: true,
    });
    expect(
      await db
        .select()
        .from(schema.collectionExclusions)
        .where(eq(schema.collectionExclusions.collectionId, r.collectionId)),
    ).toEqual([]);
  });

  it('плейлист сайта в корзине: связь не включить, а подключить YouTube заново можно', async () => {
    remote.set('PLtrashed', api([v('tr1', 'Урок 1', 0)]));
    const r = await connect('PLtrashed', 'Был');
    if (!r.ok) throw new Error(r.error);
    expect(await connect('PLtrashed', 'Второй')).toEqual({ ok: false, error: 'rule_exists' });
    await createTrash(db, null).trashPlaylist(teacher, r.collectionId);
    const mine = async () => (await sync.rules()).find((x) => x.playlistId === 'PLtrashed');
    expect(await mine()).toMatchObject({ trashed: true, enabled: false });
    expect(await sync.preview('PLtrashed')).toMatchObject({ ruleExists: false });
    expect(await sync.setEnabled(asTeacher(), r.id, true)).toEqual({
      ok: false,
      error: 'collection_trashed',
    });
    const again = await connect('PLtrashed', 'Стал');
    if (!again.ok) throw new Error(again.error);
    expect(again.collectionId).not.toBe(r.collectionId);
    expect(await mine()).toMatchObject({ id: r.id, trashed: false, enabled: true });
    tick();
    await sync.runDue();
    expect(await ids(again.collectionId)).toEqual(['tr1']);
  });
});

describe('проход синхронизации', () => {
  it('переносит серии с датами выхода на YouTube; новая серия попадает в «Новые серии»', async () => {
    remote.set('PLbook', api([v('a1', 'Урок 1', 0), v('a2', 'Урок 2', 1)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLbook',
      collectionId: null,
      title: 'Книга',
      numbering: 'release',
      publishMode: 'publish',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(await sync.runDue()).toEqual({ rules: expect.any(Number), added: 2 });
    let lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => [l.videoId, l.position, l.status])).toEqual([
      ['a1_________', 0, 'published'],
      ['a2_________', 1, 'published'],
    ]);
    expect(lessons[0]!.publishedAt?.toISOString()).toBe('2026-01-10T08:00:00.000Z');
    expect(lessons[0]!.verifiedBy).toBe(teacher);
    expect(lessons[0]!.sectionId).toBe(playlistsSection);
    expect(lessons[0]!.durationSec).toBe(600);

    // ещё не пора — ничего не делает
    expect((await sync.runDue()).rules).toBe(0);

    // на следующий день вышла новая серия
    tick(24 * 3600_000);
    remote.set(
      'PLbook',
      api([v('a1', 'Урок 1', 0), v('a2', 'Урок 2', 1), v('a3', 'Урок 3', 2, '2026-12-21')]),
    );
    expect((await sync.runDue()).added).toBe(1);
    lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => l.position)).toEqual([0, 1, 2]);
    expect(lessons[2]!.publishedAt?.toISOString()).toBe('2026-12-21T08:00:00.000Z');

    // повторный проход дублей не создаёт
    tick();
    expect((await sync.runDue()).added).toBe(0);
    expect(await lessonsOf(r.collectionId)).toHaveLength(3);
    const codes = (await journal(r.id)).map((j) => j.code);
    expect(codes.filter((c) => c === 'added')).toHaveLength(3);

    // «Новые серии»: только серия, вышедшая на сайте недавно
    const lib = createLibrary(db, () => clock);
    const fresh = await lib.newEpisodes(10, 7);
    expect(fresh.map((e) => e.slug)).toEqual([expect.stringContaining('a3_________')]);
    expect(fresh[0]!.collection.slug).toMatch(/^kniga/);
  });

  it('плейлист YouTube «новые сверху»: на сайте серии идут от первой к последней', async () => {
    // как у части плейлистов канала: новая серия добавляется в начало плейлиста
    remote.set(
      'PLdesc',
      api([
        v('q3', 'Урок 3', 0, '2026-03-01'),
        v('q2', 'Урок 2', 1, '2026-02-01'),
        v('q1', 'Урок 1', 2, '2026-01-01'),
      ]),
    );
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLdesc',
      collectionId: null,
      title: 'Новые сверху',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    tick();
    remote.set(
      'PLdesc',
      api([
        v('q4', 'Урок 4', 0, '2026-04-01'),
        v('q3', 'Урок 3', 1, '2026-03-01'),
        v('q2', 'Урок 2', 2, '2026-02-01'),
        v('q1', 'Урок 1', 3, '2026-01-01'),
      ]),
    );
    await sync.runDue();
    expect((await lessonsOf(r.collectionId)).map((l) => l.videoId)).toEqual([
      'q1_________',
      'q2_________',
      'q3_________',
      'q4_________',
    ]);
  });

  it('старый ролик, добавленный в плейлист позже, встаёт по дате и не считается новой серией', async () => {
    remote.set(
      'PLlate',
      api([v('l1', 'Урок 1', 0, '2026-01-01'), v('l3', 'Урок 3', 1, '2026-03-01')]),
    );
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLlate',
      collectionId: null,
      title: 'Поздний',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    tick();
    remote.set(
      'PLlate',
      api([
        v('l1', 'Урок 1', 0, '2026-01-01'),
        v('l3', 'Урок 3', 1, '2026-03-01'),
        v('l2', 'Урок 2', 2, '2026-02-01'),
        // часы YouTube впереди наших: дата не позже «сейчас»
        v('l4', 'Урок 4', 3, '2027-01-01'),
      ]),
    );
    await sync.runDue();
    const lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => [l.videoId, l.position])).toEqual([
      ['l1_________', 0],
      ['l2_________', 1],
      ['l3_________', 2],
      ['l4_________', 3],
    ]);
    expect(lessons[3]!.publishedAt?.toISOString()).toBe(clock.toISOString());
    const fresh = await createLibrary(db, () => clock).newEpisodes(50, 7);
    expect(fresh.map((e) => e.slug)).toContainEqual(expect.stringContaining('l4_________'));
    expect(fresh.map((e) => e.slug)).not.toContainEqual(expect.stringContaining('l2_________'));
  });

  it('большой плейлист переносится частями: следующая часть — через минуту', async () => {
    remote.set('PLbig', api(Array.from({ length: 5 }, (_, i) => v(`b${i}`, `Урок ${i}`, i))));
    const small = createYoutubeSync({
      db,
      now: () => clock,
      maxNewPerRun: 2,
      fetchPlaylist: async (id) => remote.get(id) ?? { ok: false, error: 'not_found' },
    });
    const r = await small.createRule(asTeacher(), {
      playlist: 'PLbig',
      collectionId: null,
      title: 'Большой',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    tick(); // остальные правила тоже подошли: смотрим только на это
    await small.runDue();
    let [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(await lessonsOf(r.collectionId)).toHaveLength(2);
    expect(rule!.nextCheckAt.getTime() - clock.getTime()).toBe(60_000);
    tick(60_000);
    await small.runDue();
    tick(60_000);
    await small.runDue();
    [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect((await lessonsOf(r.collectionId)).map((l) => l.videoId)).toEqual(
      [0, 1, 2, 3, 4].map((i) => `b${i}`.padEnd(11, '_')),
    );
    expect(rule!.nextCheckAt.getTime() - clock.getTime()).toBe(SYNC_INTERVAL_MS);
  });

  it('номер серии из названия: место по номеру без повторов; нет номера — в конец с предупреждением', async () => {
    remote.set(
      'PLnumbers',
      api([v('n10', '10) Тафсир', 0), v('n2', 'Урок 2. Тафсир', 1), v('nx', 'Вступление', 2)]),
    );
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLnumbers',
      collectionId: null,
      title: 'Тафсир',
      numbering: 'title',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    let lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => [l.videoId, l.position])).toEqual([
      ['n2_________', 0],
      ['n10________', 1],
      ['nx_________', 2],
    ]);
    expect(await journal(r.id)).toContainEqual({
      level: 'warning',
      code: 'number_not_found',
      externalId: 'nx_________',
    });

    // поздно добавленная серия 5 встаёт между 2 и 10, места не повторяются
    tick();
    remote.set(
      'PLnumbers',
      api([
        v('n10', '10) Тафсир', 0),
        v('n2', 'Урок 2. Тафсир', 1),
        v('nx', 'Вступление', 2),
        v('n5', '5) Тафсир', 3),
      ]),
    );
    await sync.runDue();
    lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => l.videoId)).toEqual([
      'n2_________',
      'n5_________',
      'n10________',
      'nx_________',
    ]);
    expect(lessons.map((l) => l.position)).toEqual([0, 1, 2, 3]);
  });

  it('свой образец номера: «1-ра дакъа»', async () => {
    remote.set(
      'PLtemplate',
      api([
        v('tp3', 'Iилма 3-ра дакъа', 0),
        v('tp1', 'Iилма 1-ра дакъа', 1),
        v('tp2', 'Iилма 2 - ра дакъа', 2),
      ]),
    );
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLtemplate',
      collectionId: null,
      title: 'Iилма',
      numbering: 'title',
      numberTemplate: '1-ра дакъа',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    expect((await lessonsOf(r.collectionId)).map((l) => l.videoId)).toEqual([
      'tp1________',
      'tp2________',
      'tp3________',
    ]);
    expect((await journal(r.id)).map((j) => j.code)).not.toContain('number_not_found');
  });

  it('плейлист из наполнения (у всех уроков одна дата): старый ролик встаёт по дате YouTube, а не в начало', async () => {
    const seededAt = new Date('2026-12-20T00:00:00Z');
    const [col] = await db
      .insert(collections)
      .values({
        kind: 'playlist',
        sectionId: playlistsSection,
        slug: 'seeded-dates',
        title: { ru: 'Из наполнения' },
        externalSource: 'youtube',
        externalId: 'PLseededDates',
        status: 'published',
        createdAt: seededAt,
      })
      .returning({ id: collections.id });
    for (const [position, id] of ['sd1', 'sd2', 'sd4'].entries()) {
      const [item] = await db
        .insert(contentItems)
        .values({
          type: 'lesson',
          format: 'video',
          sectionId: playlistsSection,
          slug: `seeded-${id}`,
          title: { ru: `Урок ${id.slice(2)}` },
          source: 'youtube',
          externalId: id.padEnd(11, '_'),
          status: 'published',
          publishedAt: seededAt,
          verifiedBy: teacher,
          verifiedAt: seededAt,
        })
        .returning({ id: contentItems.id });
      await db
        .insert(collectionItems)
        .values({ collectionId: col!.id, contentItemId: item!.id, position });
    }
    remote.set(
      'PLseededDates',
      api([
        v('sd1', 'Урок 1', 0, '2025-01-01'),
        v('sd2', 'Урок 2', 1, '2025-02-01'),
        v('sd4', 'Урок 4', 2, '2025-04-01'),
        v('sd3', 'Урок 3', 3, '2025-03-01'), // добавлен в плейлист позже
        v('sd5', 'Урок 5', 4, '2026-12-22'), // новая серия
      ]),
    );
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLseededDates',
      collectionId: null,
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    clock = new Date('2026-12-23T10:00:00Z');
    await sync.runDue();
    expect((await lessonsOf(col!.id)).map((l) => l.videoId)).toEqual(
      ['sd1', 'sd2', 'sd3', 'sd4', 'sd5'].map((id) => id.padEnd(11, '_')),
    );
    // «новая серия» — только вышедшая после появления плейлиста на сайте
    const fresh = await createLibrary(db, () => clock).newEpisodes(50, 7);
    const slugs = fresh.map((e) => e.slug);
    expect(slugs).toContainEqual(expect.stringContaining('sd5________'));
    expect(slugs.some((s) => s.startsWith('seeded-'))).toBe(false);
  });

  it('ролик из «Видео» переносится в плейлист без дубля; удалённый урок не возвращается', async () => {
    const now = new Date();
    const [solo] = await db
      .insert(contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        sectionId: videosSection,
        slug: 'solo',
        title: { ru: 'Отдельное видео' },
        source: 'youtube',
        externalId: 'solo_______',
        status: 'published',
        publishedAt: now,
        verifiedBy: teacher,
        verifiedAt: now,
      })
      .returning({ id: contentItems.id });
    await db.insert(contentItems).values({
      type: 'lesson',
      format: 'video',
      slug: 'gone',
      title: { ru: 'Удалён' },
      source: 'youtube',
      externalId: 'gone_______',
      deletedAt: now,
    });
    remote.set('PLmove', api([v('solo', 'Отдельное видео', 0), v('gone', 'Удалён', 1)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLmove',
      collectionId: null,
      title: 'Перенос',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    expect((await sync.runDue()).added).toBe(1);
    const lessons = await lessonsOf(r.collectionId);
    expect(lessons.map((l) => l.videoId)).toEqual(['solo_______']);
    const [moved] = await db.select().from(contentItems).where(eq(contentItems.id, solo!.id));
    expect(moved!.sectionId).toBe(playlistsSection);
    expect(moved!.title).toEqual({ ru: 'Отдельное видео' }); // правки не перезаписываются
    expect((await journal(r.id)).map((j) => j.code)).toEqual(['linked']);
    const [linked] = await db
      .select({ action: schema.auditLog.action, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, solo!.id));
    expect(linked).toMatchObject({
      action: 'import.youtube.link',
      after: { rule: r.id, collection: r.collectionId, movedFromVideos: true },
    });
  });

  it('ролик, который не удалось добавить, — одна запись в журнале, а не каждые 15 минут', async () => {
    // адрес урока уже занят другим материалом: раньше такой ролик молча пропадал
    await db.insert(contentItems).values({
      type: 'article',
      slug: 'urok-1-clash______',
      title: { ru: 'Статья' },
    });
    remote.set('PLclash', api([v('clash', 'Урок 1', 0), v('fine', 'Урок 2', 1)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLclash',
      collectionId: null,
      title: 'Конфликт',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    tick();
    await sync.runDue();
    expect((await lessonsOf(r.collectionId)).map((l) => l.videoId)).toEqual(['fine_______']);
    expect((await journal(r.id)).filter((j) => j.code === 'item_failed')).toEqual([
      { level: 'error', code: 'item_failed', externalId: 'clash______' },
    ]);
  });

  it('без ключа не видно конца плейлиста — предупреждение у правила и одна запись в журнале', async () => {
    remote.set('PLtail', rss([v('tl1', 'Урок 1', 0)], { tailHidden: true }));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLtail',
      collectionId: null,
      title: 'Хвост',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    tick();
    await sync.runDue();
    let [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule).toMatchObject({ lastError: null, lastWarning: 'rss_tail_hidden' });
    expect((await journal(r.id)).filter((j) => j.code === 'rss_tail_hidden')).toHaveLength(1);

    // ключ есть, но не сработал (квота) — причина видна лектору
    remote.set('PLtail', rss([v('tl1', 'Урок 1', 0)], { tailHidden: true, apiError: 'quota' }));
    tick();
    await sync.runDue();
    [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule!.lastWarning).toBe('api_quota');

    // всё прочитано через API — предупреждение снимается
    remote.set('PLtail', api([v('tl1', 'Урок 1', 0)]));
    tick();
    await sync.runDue();
    [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule!.lastWarning).toBeNull();
  });

  it('сбой при обработке одного правила не мешает остальным; причина — в журнале', async () => {
    remote.set('PLok', api([v('ok1', 'Урок 1', 0)]));
    const broken = createYoutubeSync({
      db,
      now: () => clock,
      fetchPlaylist: async (id) => {
        if (id === 'PLboom') throw new Error('boom');
        return remote.get(id) ?? { ok: false, error: 'not_found' };
      },
    });
    const bad = await broken.createRule(asTeacher(), {
      playlist: 'PLboom',
      collectionId: null,
      title: 'Сбой',
      numbering: 'release',
      publishMode: 'publish',
    });
    const good = await broken.createRule(asTeacher(), {
      playlist: 'PLok',
      collectionId: null,
      title: 'Хорошее',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!bad.ok || !good.ok) throw new Error('rule');
    tick();
    await broken.runDue();
    expect(await lessonsOf(good.collectionId)).toHaveLength(1);
    const [rule] = await db.select().from(importRules).where(eq(importRules.id, bad.id));
    expect(rule).toMatchObject({ lastError: 'internal', failures: 1, lockedUntil: null });
    expect((await journal(bad.id)).map((j) => j.code)).toEqual(['internal']);
  });

  it('пропавший из плейлиста ролик: урок остаётся, предупреждение одно', async () => {
    remote.set('PLshrink', api([v('s1', 'Урок 1', 0), v('s2', 'Урок 2', 1)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLshrink',
      collectionId: null,
      title: 'Сокращение',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    remote.set('PLshrink', api([v('s2', 'Урок 2', 0)]));
    tick();
    await sync.runDue();
    tick();
    await sync.runDue();
    expect(await lessonsOf(r.collectionId)).toHaveLength(2);
    const warnings = (await journal(r.id)).filter((j) => j.code === 'missing_in_playlist');
    expect(warnings).toEqual([
      { level: 'warning', code: 'missing_in_playlist', externalId: 's1_________' },
    ]);

    // RSS видит только начало плейлиста — по нему пропажу не определяем
    remote.set('PLshrink', rss([]));
    tick();
    await sync.runDue();
    expect((await journal(r.id)).filter((j) => j.code === 'missing_in_playlist')).toHaveLength(1);
  });

  it('сбой YouTube: сайт не ломается, попытки реже, в журнале одна запись; после восстановления — снова как обычно', async () => {
    remote.set('PLflaky', api([v('f1', 'Урок 1', 0)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLflaky',
      collectionId: null,
      title: 'Нестабильный',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();

    remote.set('PLflaky', { ok: false, error: 'quota' });
    for (let i = 0; i < 3; i++) {
      tick(6 * 3600_000);
      await sync.runDue();
    }
    let [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule).toMatchObject({ failures: 3, lastError: 'quota', enabled: true });
    expect(rule!.nextCheckAt.getTime() - clock.getTime()).toBe(4 * SYNC_INTERVAL_MS);
    expect((await journal(r.id)).filter((j) => j.level === 'error')).toEqual([
      { level: 'error', code: 'quota', externalId: null },
    ]);

    remote.set('PLflaky', api([v('f1', 'Урок 1', 0), v('f2', 'Урок 2', 1)]));
    tick(6 * 3600_000);
    expect((await sync.runDue()).added).toBe(1);
    [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule).toMatchObject({ failures: 0, lastError: null });
    expect((await journal(r.id)).map((j) => j.code)).toContain('recovered');
  });

  it('правило редактора создаёт черновики; если автор перестал быть преподавателем — тоже черновики', async () => {
    remote.set('PLdraft', api([v('d1', 'Урок 1', 0, '2026-01-05')]));
    const r = await sync.createRule(asEditor(), {
      playlist: 'PLdraft',
      collectionId: null,
      title: 'Черновики',
      numbering: 'release',
      publishMode: 'draft',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    const drafts = await lessonsOf(r.collectionId);
    expect(drafts.map((l) => l.status)).toEqual(['draft']);
    // плейлист помощника слушатели не видят, пока его не откроет преподаватель
    const status = async () =>
      (await db.select().from(collections).where(eq(collections.id, r.collectionId)))[0]!.status;
    expect(await status()).toBe('draft');
    const counts = async () => {
      const rule = (await sync.rules()).find((x) => x.id === r.id)!;
      return { lessons: rule.lessons, published: rule.published, drafts: rule.drafts };
    };
    expect(await counts()).toEqual({ lessons: 1, published: 0, drafts: 1 });
    const lib = createLibrary(db, () => clock);
    const [col] = await db.select().from(collections).where(eq(collections.id, r.collectionId));
    expect(await lib.collection(col!.slug)).toBeNull();
    // преподаватель публикует черновик — дата выхода на YouTube сохраняется
    const [draft] = await db
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(eq(contentItems.externalId, 'd1_________'));
    expect(await createStudio(db, { now: () => clock }).publish(teacher, draft!.id)).toEqual({
      ok: true,
    });
    const [published] = await lessonsOf(r.collectionId);
    expect(published).toMatchObject({ status: 'published', verifiedBy: teacher });
    expect(published!.publishedAt?.toISOString()).toBe('2026-01-05T08:00:00.000Z');
    // преподаватель опубликовал урок в плейлисте помощника — плейлист открылся вместе с ним
    expect(await status()).toBe('published');
    expect((await lib.collection(col!.slug))?.items).toHaveLength(1);
    const opened = await db
      .select({ action: schema.auditLog.action, actor: schema.auditLog.actorId })
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.entity, 'collection'), eq(schema.auditLog.entityId, r.collectionId)),
      );
    expect(opened).toEqual([{ action: 'collection.publish', actor: teacher }]);
    expect(await counts()).toEqual({ lessons: 1, published: 1, drafts: 0 });
    // урок в архиве — не черновик: в кабинете не просим его опубликовать
    await db.update(contentItems).set({ status: 'archived' }).where(eq(contentItems.id, draft!.id));
    expect(await counts()).toEqual({ lessons: 1, published: 0, drafts: 0 });

    const former = await user('teacher');
    remote.set('PLformer', api([v('t1', 'Урок 1', 0)]));
    const r2 = await sync.createRule(
      { userId: former, canPublish: true },
      {
        playlist: 'PLformer',
        collectionId: null,
        title: 'Бывший',
        numbering: 'release',
        publishMode: 'publish',
      },
    );
    if (!r2.ok) throw new Error(r2.error);
    await db.update(users).set({ role: 'editor' }).where(eq(users.id, former));
    tick();
    await sync.runDue();
    expect((await lessonsOf(r2.collectionId)).map((l) => l.status)).toEqual(['draft']);
    expect((await journal(r2.id)).map((j) => j.code)).toContain('publish_needs_teacher');
  });

  it('плейлист помощника с уже опубликованными уроками открывает только преподаватель', async () => {
    const at = new Date();
    await db.insert(contentItems).values({
      type: 'lesson',
      format: 'video',
      sectionId: videosSection,
      slug: 'pub-before',
      title: { ru: 'Уже опубликован' },
      source: 'youtube',
      externalId: 'pubbefore__',
      status: 'published',
      publishedAt: at,
      verifiedBy: teacher,
      verifiedAt: at,
    });
    remote.set('PLhelper', api([v('pubbefore', 'Уже опубликован', 0)]));
    const r = await sync.createRule(asEditor(), {
      playlist: 'PLhelper',
      collectionId: null,
      title: 'Плейлист помощника',
      numbering: 'release',
      publishMode: 'draft',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    const [col] = await db.select().from(collections).where(eq(collections.id, r.collectionId));
    expect(col!.status).toBe('draft');
    // опубликованный урок перенесён, но название и состав выбрал помощник — слушатель не видит
    const lib = createLibrary(db, () => clock);
    expect(await lib.collection(col!.slug)).toBeNull();
    const rule = (await sync.rules()).find((x) => x.id === r.id)!;
    expect(rule).toMatchObject({ published: 1, drafts: 0, collection: { status: 'draft' } });

    expect(await sync.showCollection(asEditor(), r.id)).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await sync.showCollection(asTeacher(), crypto.randomUUID())).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await sync.showCollection(asTeacher(), r.id)).toEqual({ ok: true });
    expect((await lib.collection(col!.slug))?.items).toHaveLength(1);
    const entries = await db
      .select({ action: schema.auditLog.action, actor: schema.auditLog.actorId })
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.entity, 'collection'), eq(schema.auditLog.entityId, r.collectionId)),
      );
    expect(entries).toEqual([{ action: 'collection.publish', actor: teacher }]);
    // повторно — без ошибки и без второй записи
    expect(await sync.showCollection(asTeacher(), r.id)).toEqual({ ok: true });
  });

  it('плейлист на сайте удалён — правило выключается с понятной ошибкой', async () => {
    remote.set('PLorphan', api([v('o1', 'Урок 1', 0)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLorphan',
      collectionId: null,
      title: 'Сирота',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await db
      .update(collections)
      .set({ deletedAt: clock })
      .where(eq(collections.id, r.collectionId));
    tick();
    await sync.runDue();
    const [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule).toMatchObject({ enabled: false, lastError: 'collection_missing' });
  });

  it('плейлист удалили посреди прохода — остальные ролики не разбираются', async () => {
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLgonemid',
      collectionId: null,
      title: 'Удалят на ходу',
      numbering: 'release',
      publishMode: 'draft',
    });
    if (!r.ok) throw new Error(r.error);
    remote.set(
      'PLgonemid',
      api(Array.from({ length: 6 }, (_, i) => v(`gone${i}`, `Урок ${i}`, i, `2026-02-0${i + 1}`))),
    );
    // триггер: второй добавленный урок «удаляет» плейлист, как человек в кабинете
    await db.execute(sql`CREATE FUNCTION test_trash() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT count(*) FROM collection_items WHERE collection_id = NEW.collection_id) = 2 THEN
          UPDATE collections SET deleted_at = now() WHERE id = NEW.collection_id;
        END IF;
        RETURN NULL;
      END $$`);
    await db.execute(
      sql`CREATE TRIGGER test_trash AFTER INSERT ON collection_items FOR EACH ROW EXECUTE FUNCTION test_trash()`,
    );
    try {
      tick();
      await sync.runDue();
    } finally {
      await db.execute(sql`DROP TRIGGER test_trash ON collection_items`);
      await db.execute(sql`DROP FUNCTION test_trash()`);
    }
    expect(await lessonsOf(r.collectionId)).toHaveLength(2);
    const [rule] = await db.select().from(importRules).where(eq(importRules.id, r.id));
    expect(rule).toMatchObject({ enabled: false, lastError: 'collection_missing' });
  });

  it('два обработчика одновременно не берут одно правило и не создают дублей', async () => {
    remote.set('PLrace', api(Array.from({ length: 20 }, (_, i) => v(`r${i}`, `Урок ${i}`, i))));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLrace',
      collectionId: null,
      title: 'Гонка',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    tick();
    const other = createYoutubeSync({
      db,
      now: () => clock,
      fetchPlaylist: async (id) => remote.get(id) ?? { ok: false, error: 'not_found' },
    });
    const [a, b] = await Promise.all([sync.runDue(), other.runDue()]);
    expect(a.added + b.added).toBe(20);
    const lessons = await lessonsOf(r.collectionId);
    expect(lessons).toHaveLength(20);
    expect(new Set(lessons.map((l) => l.position)).size).toBe(20);
  });

  it('«Проверить сейчас», выключение и удаление правила', async () => {
    remote.set('PLmanual', api([v('m1', 'Урок 1', 0)]));
    const r = await sync.createRule(asTeacher(), {
      playlist: 'PLmanual',
      collectionId: null,
      title: 'Вручную',
      numbering: 'release',
      publishMode: 'publish',
    });
    if (!r.ok) throw new Error(r.error);
    await sync.runDue();
    remote.set('PLmanual', api([v('m1', 'Урок 1', 0), v('m2', 'Урок 2', 1)]));
    expect(await sync.checkNow(r.id)).toBe(true);
    expect((await sync.runDue()).added).toBe(1);

    expect(await sync.setEnabled(asTeacher(), r.id, false)).toEqual({ ok: true });
    // редактор не может снова включить правило с публикацией, которое выключил преподаватель
    expect(await sync.setEnabled(asEditor(), r.id, true)).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await sync.setEnabled(asTeacher(), crypto.randomUUID(), false)).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await sync.checkNow(r.id)).toBe(false);
    const before = (await db.select().from(importRules).where(eq(importRules.id, r.id)))[0]!;
    tick(24 * 3600_000);
    await sync.runDue();
    const after = (await db.select().from(importRules).where(eq(importRules.id, r.id)))[0]!;
    expect(after.lastCheckedAt).toEqual(before.lastCheckedAt); // выключенное не проверяется

    expect(await sync.deleteRule(asTeacher(), r.id)).toBe(true);
    // уроки и журнал остаются
    expect(await lessonsOf(r.collectionId)).toHaveLength(2);
    const audit = await db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.entity, 'import_rule'), eq(schema.auditLog.entityId, r.id)));
    expect(audit.map((a) => a.action)).toEqual([
      'import.rule.create',
      'import.rule.disable',
      'import.rule.delete',
    ]);
  });

  it('предпросмотр: название, сколько новых, найденный плейлист сайта', async () => {
    remote.set(
      'PLpreview',
      api([v('pv', 'Урок 7', 0, '2026-02-01'), v('a1', 'Урок 1', 1)], 'Предпросмотр'),
    );
    const p = await sync.preview('https://www.youtube.com/playlist?list=PLpreview');
    expect(p).toMatchObject({
      ok: true,
      playlistId: 'PLpreview',
      title: 'Предпросмотр',
      total: 2,
      fresh: 1, // a1 уже есть на сайте
      tailHidden: false,
      apiError: null,
      newestFirst: true,
      collection: null,
      ruleExists: false,
    });
    remote.set(
      'PLpreviewRss',
      rss([v('pr1', 'Урок 1', 0)], { tailHidden: true, apiError: 'bad_key' }),
    );
    expect(await sync.preview('PLpreviewRss')).toMatchObject({
      ok: true,
      via: 'rss',
      tailHidden: true,
      apiError: 'bad_key',
    });
    // сначала самые свежие ролики, с номером, который найдётся в названии
    expect(p.ok && p.sample).toEqual([
      { title: 'Урок 7', number: 7 },
      { title: 'Урок 1', number: 1 },
    ]);
    expect(await sync.preview('не ссылка')).toEqual({ ok: false, error: 'bad_playlist' });
    expect(await sync.preview('PLmissing')).toEqual({ ok: false, error: 'not_found' });
  });
});
