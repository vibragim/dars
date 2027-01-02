import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { resumeFrom } from './library';
import { createProgress, isCompleted, type ProgressService } from './progress';

let db: Database;
let stop: () => Promise<void>;
let progress: ProgressService;
let clock = new Date('2026-12-22T10:00:00Z');
const at = (min: number) => new Date(clock.getTime() + min * 60_000);

async function newUser() {
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'listener' })
    .returning({ id: schema.users.id });
  return u!.id;
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  progress = createProgress(db, () => clock);
  const [teacher] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  const verified = { verifiedBy: teacher!.id, verifiedAt: clock, publishedAt: clock };
  const item = (slug: string, extra: Partial<typeof schema.contentItems.$inferInsert> = {}) => ({
    type: 'lesson' as const,
    format: 'video' as const,
    slug,
    title: { ru: slug },
    status: 'published' as const,
    durationSec: 1000,
    ...verified,
    ...extra,
  });
  await db
    .insert(schema.contentItems)
    .values([
      item('a'),
      item('b'),
      item('c'),
      item('draft', { status: 'draft', verifiedBy: null, verifiedAt: null, publishedAt: null }),
    ]);
});
afterAll(async () => stop?.());

describe('позиция просмотра', () => {
  it('сохраняет и читает только свою позицию', async () => {
    const me = await newUser();
    const other = await newUser();
    await progress.save(me, [
      { slug: 'a', positionSec: 120, durationSec: 1000, clientUpdatedAt: at(0) },
    ]);
    expect((await progress.forSlugs(me, ['a'])).get('a')).toEqual({
      positionSec: 120,
      durationSec: 1000,
      completed: false,
      at: at(0).getTime(),
    });
    expect((await progress.forSlugs(other, ['a'])).size).toBe(0);
  });

  it('снятая отметка «Просмотрено» убирает только свою запись этого урока', async () => {
    const me = await newUser();
    const other = await newUser();
    const done = { positionSec: 0, completed: true, clientUpdatedAt: at(0) };
    await progress.save(me, [
      { slug: 'a', ...done },
      { slug: 'b', ...done },
    ]);
    await progress.save(other, [{ slug: 'a', ...done }]);
    await progress.forget(me, 'a');
    await progress.forget(me, 'нет-такого');
    expect([...(await progress.forSlugs(me, ['a', 'b'])).keys()]).toEqual(['b']);
    expect((await progress.forSlugs(other, ['a'])).get('a')?.completed).toBe(true);
  });

  it('две одновременные записи одних уроков в разном порядке не мешают друг другу', async () => {
    const me = await newUser();
    const batch = (slugs: string[]) =>
      slugs.map((slug) => ({ slug, positionSec: 10, clientUpdatedAt: at(0) }));
    const jobs = Array.from({ length: 30 }, (_, i) =>
      progress.save(me, batch(i % 2 ? ['a', 'b', 'c'] : ['c', 'b', 'a'])),
    );
    expect(await Promise.all(jobs)).toEqual(Array(30).fill(3));
  });

  it('при конфликте устройств побеждает более позднее событие, а не последний запрос', async () => {
    const me = await newUser();
    await progress.save(me, [{ slug: 'a', positionSec: 500, clientUpdatedAt: at(5) }]);
    // устройство без сети прислало старое событие позже
    await progress.save(me, [{ slug: 'a', positionSec: 100, clientUpdatedAt: at(1) }]);
    expect((await progress.forSlugs(me, ['a'])).get('a')?.positionSec).toBe(500);
  });

  it('отдаёт время того события, чья позиция сохранена: по нему плеер сравнит с устройством', async () => {
    const me = await newUser();
    await progress.save(me, [{ slug: 'a', positionSec: 500, clientUpdatedAt: at(-5) }]);
    await progress.save(me, [{ slug: 'a', positionSec: 100, clientUpdatedAt: at(-9) }]);
    expect((await progress.forSlugs(me, ['a'])).get('a')).toMatchObject({
      positionSec: 500,
      at: at(-5).getTime(),
    });
  });

  it('позднее пришедшее «досмотрено» не теряется, но позицию не откатывает', async () => {
    const me = await newUser();
    await progress.save(me, [{ slug: 'a', positionSec: 100, clientUpdatedAt: at(-5) }]);
    // телефон без сети досмотрел урок раньше, а прислал позже
    await progress.save(me, [
      { slug: 'a', positionSec: 1000, durationSec: 1000, completed: true, clientUpdatedAt: at(-9) },
    ]);
    expect((await progress.forSlugs(me, ['a'])).get('a')).toMatchObject({
      positionSec: 100,
      completed: true,
    });
  });

  it('повторы одного урока в пачке: побеждает самое позднее событие', async () => {
    const me = await newUser();
    await progress.save(me, [
      { slug: 'a', positionSec: 100, clientUpdatedAt: at(-9) },
      { slug: 'a', positionSec: 300, clientUpdatedAt: at(-7) },
      { slug: 'a', positionSec: 200, clientUpdatedAt: at(-8) },
    ]);
    expect((await progress.forSlugs(me, ['a'])).get('a')?.positionSec).toBe(300);
  });

  it('часы устройства из будущего не блокируют следующие записи', async () => {
    const me = await newUser();
    await progress.save(me, [
      { slug: 'a', positionSec: 50, clientUpdatedAt: new Date('2099-01-01') },
    ]);
    clock = at(1);
    await progress.save(me, [{ slug: 'a', positionSec: 60, clientUpdatedAt: clock }]);
    expect((await progress.forSlugs(me, ['a'])).get('a')?.positionSec).toBe(60);
  });

  it('черновик и неизвестный урок не сохраняются; значения ограничены', async () => {
    const me = await newUser();
    const saved = await progress.save(me, [
      { slug: 'draft', positionSec: 10, clientUpdatedAt: clock },
      { slug: 'nope', positionSec: 10, clientUpdatedAt: clock },
      { slug: 'b', positionSec: -5, clientUpdatedAt: clock },
      { slug: 'c', positionSec: 10 ** 9, clientUpdatedAt: clock },
    ]);
    expect(saved).toBe(2);
    const map = await progress.forSlugs(me, ['b', 'c', 'draft']);
    expect(map.get('b')?.positionSec).toBe(0);
    expect(map.get('c')?.positionSec).toBe(86_400);
    expect(map.has('draft')).toBe(false);
  });

  it('досмотренный урок остаётся досмотренным и уходит из «Продолжить»', async () => {
    const me = await newUser();
    await progress.save(me, [
      { slug: 'a', positionSec: 300, durationSec: 1000, clientUpdatedAt: at(1) },
      { slug: 'b', positionSec: 980, durationSec: 1000, clientUpdatedAt: at(2) },
      { slug: 'c', positionSec: 5, durationSec: 1000, clientUpdatedAt: at(3) },
    ]);
    expect((await progress.continueWatching(me, 10)).map((i) => i.slug)).toEqual(['a']);
    await progress.save(me, [{ slug: 'b', positionSec: 10, clientUpdatedAt: at(4) }]);
    expect((await progress.forSlugs(me, ['b'])).get('b')?.completed).toBe(true);
  });

  it('«Продолжить» не показывает снятые с публикации уроки', async () => {
    const me = await newUser();
    await progress.save(me, [{ slug: 'a', positionSec: 300, clientUpdatedAt: at(1) }]);
    await db.update(schema.contentItems).set({ deletedAt: clock }).where(sqlSlug('a'));
    expect(await progress.continueWatching(me, 10)).toEqual([]);
    await db.update(schema.contentItems).set({ deletedAt: null }).where(sqlSlug('a'));
  });
});

describe('«Продолжить» в циклах', () => {
  // Плейлист «Цикл»: c1, c2, черновик, c3, c4. Аудиосерия «Второй»: t1, t2.
  // Подборка (не цикл): s1, s2. Урок x сразу в двух плейлистах: «Аа» = x, y
  // (идёт первым по порядку) и «Бб» = p, x, q. Shorts sh1 — вне циклов.
  let cycleId: string;

  beforeAll(async () => {
    const [teacher] = await db
      .insert(schema.users)
      .values({ role: 'teacher' })
      .returning({ id: schema.users.id });
    const published = {
      type: 'lesson' as const,
      format: 'audio' as const,
      status: 'published' as const,
      durationSec: 1000,
      verifiedBy: teacher!.id,
      verifiedAt: clock,
      publishedAt: clock,
    };
    const slugs = ['c1', 'c2', 'c3', 'c4', 't1', 't2', 's1', 's2', 'x', 'y', 'p', 'q', 'm1', 'm2'];
    const items = await db
      .insert(schema.contentItems)
      .values([
        ...slugs.map((slug) => ({ ...published, slug, title: { ru: slug } })),
        { type: 'lesson' as const, format: 'audio' as const, slug: 'c-draft', title: { ru: 'x' } },
        {
          ...published,
          type: 'short' as const,
          format: 'video' as const,
          slug: 'sh1',
          title: { ru: 'sh1' },
          durationSec: 180,
        },
        {
          ...published,
          type: 'short' as const,
          format: 'video' as const,
          slug: 'msh',
          title: { ru: 'msh' },
          durationSec: 180,
        },
      ])
      .returning({ id: schema.contentItems.id, slug: schema.contentItems.slug });
    const id = (slug: string) => items.find((i) => i.slug === slug)!.id;
    const cols = await db
      .insert(schema.collections)
      .values(
        [
          { kind: 'playlist' as const, slug: 'cycle', title: { ru: 'Цикл' }, position: 0 },
          { kind: 'audio_series' as const, slug: 'two', title: { ru: 'Второй' }, position: 1 },
          { kind: 'collection' as const, slug: 'picks', title: { ru: 'Подборка' }, position: 2 },
          { kind: 'playlist' as const, slug: 'aa', title: { ru: 'Аа' }, position: 0 },
          { kind: 'playlist' as const, slug: 'bb', title: { ru: 'Бб' }, position: 3 },
          { kind: 'playlist' as const, slug: 'mixed', title: { ru: 'С Shorts' }, position: 4 },
        ].map((c) => ({ ...c, status: 'published' as const })),
      )
      .returning({ id: schema.collections.id });
    cycleId = cols[0]!.id;
    await db.insert(schema.collectionItems).values([
      ...['c1', 'c2', 'c-draft', 'c3', 'c4'].map((s, i) => ({
        collectionId: cols[0]!.id,
        contentItemId: id(s),
        position: i,
      })),
      ...['t1', 't2'].map((s, i) => ({
        collectionId: cols[1]!.id,
        contentItemId: id(s),
        position: i,
      })),
      ...['s1', 's2'].map((s, i) => ({
        collectionId: cols[2]!.id,
        contentItemId: id(s),
        position: i,
      })),
      ...['x', 'y'].map((s, i) => ({
        collectionId: cols[3]!.id,
        contentItemId: id(s),
        position: i,
      })),
      ...['p', 'x', 'q'].map((s, i) => ({
        collectionId: cols[4]!.id,
        contentItemId: id(s),
        position: i,
      })),
      // на канале Shorts бывают и внутри плейлиста
      ...['m1', 'msh', 'm2'].map((s, i) => ({
        collectionId: cols[5]!.id,
        contentItemId: id(s),
        position: i,
      })),
    ]);
  });

  // время в прошлом: время устройства из будущего сервер обрезает до «сейчас»
  const done = (slug: string, min: number) => ({
    slug,
    positionSec: 1000,
    durationSec: 1000,
    clientUpdatedAt: at(min - 60),
  });
  const part = (slug: string, sec: number, min: number) => ({
    slug,
    positionSec: sec,
    durationSec: 1000,
    clientUpdatedAt: at(min - 60),
  });
  const shown = async (me: string) =>
    (await progress.continueWatching(me, 6)).map((i) => [i.slug, i.positionSec]);

  it('дослушал урок цикла — в «Продолжить» следующий урок', async () => {
    const me = await newUser();
    await progress.save(me, [done('c1', 1)]);
    expect(await shown(me)).toEqual([['c2', 0]]);
    // подпись и ссылка ведут по этому циклу
    expect((await progress.continueWatching(me, 6))[0]!.collection).toEqual({
      slug: 'cycle',
      title: { ru: 'Цикл' },
    });
  });

  it('один цикл — одна карточка: где остановился в последний раз', async () => {
    const me = await newUser();
    // начал c2, потом переслушал c1 до конца — следующий c2, с сохранённого места
    await progress.save(me, [part('c2', 300, 1), done('c1', 2)]);
    expect(await shown(me)).toEqual([['c2', 300]]);
    await progress.save(me, [part('c3', 120, 3)]);
    expect(await shown(me)).toEqual([['c3', 120]]);
  });

  it('сколько уроков плейлиста просмотрено: только свои, дослушанные и видимые', async () => {
    const [me, other] = [await newUser(), await newUser()];
    await progress.save(me, [done('c1', 1), done('c3', 2), part('c2', 300, 3), done('t1', 4)]);
    await progress.save(other, [done('c4', 1)]);
    expect([...(await progress.doneByCollection(me, ['cycle', 'two', 'aa']))].sort()).toEqual([
      ['cycle', 2],
      ['two', 1],
    ]);
    // урок скрыли — в счёт он не идёт, как и в «N уроков» рядом
    const status = (s: 'archived' | 'published') =>
      db.update(schema.contentItems).set({ status: s }).where(eq(schema.contentItems.slug, 'c3'));
    await status('archived');
    expect((await progress.doneByCollection(me, ['cycle'])).get('cycle')).toBe(1);
    await status('published');
    expect(await progress.doneByCollection(me, [])).toEqual(new Map());
  });

  it('черновик и уже дослушанные уроки пропускаются', async () => {
    const me = await newUser();
    // c2 и c3 дослушаны раньше, затем переслушан c1: следующий недослушанный — c4
    await progress.save(me, [done('c2', 1), done('c3', 2), done('c1', 3)]);
    expect(await shown(me)).toEqual([['c4', 0]]);
  });

  it('цикл дослушан до конца — карточки нет', async () => {
    const me = await newUser();
    await progress.save(me, [done('t1', 1), done('t2', 2)]);
    expect(await shown(me)).toEqual([]);
  });

  it('завершённый цикл остаётся в «Продолжить» у того, кто не дослушал', async () => {
    const me = await newUser();
    await progress.save(me, [done('c1', 1)]);
    await db
      .update(schema.collections)
      .set({ finishedAt: clock })
      .where(eq(schema.collections.id, cycleId));
    try {
      expect(await shown(me)).toEqual([['c2', 0]]);
    } finally {
      await db
        .update(schema.collections)
        .set({ finishedAt: null })
        .where(eq(schema.collections.id, cycleId));
    }
  });

  it('карточки по последнему действию; урок вне цикла — только недослушанный', async () => {
    const me = await newUser();
    await progress.save(me, [
      done('c1', 1),
      part('a', 200, 2),
      done('s1', 3), // подборка — не цикл: дальше по ней не ведём
      done('t1', 4),
      part('b', 5, 5), // открыл и сразу закрыл — не в счёт
    ]);
    expect(await shown(me)).toEqual([
      ['t2', 0],
      ['a', 200],
      ['c2', 0],
    ]);
    // урок вне циклов — без подписи цикла
    expect((await progress.continueWatching(me, 6))[1]!.collection).toBeNull();
    expect((await progress.continueWatching(me, 2)).map((i) => i.slug)).toEqual(['t2', 'a']);
  });

  it('послушал последний урок вне очереди — место в цикле не теряется', async () => {
    // дослушал c1, c2 и сразу последний c4 (например, новый из «Что нового»): дальше c3
    const me = await newUser();
    await progress.save(me, [done('c1', 1), done('c2', 2), done('c4', 3)]);
    expect(await shown(me)).toEqual([['c3', 0]]);
    // остановился посреди c2, потом дослушал последний c4: вернуться в c2 с того же места
    const other = await newUser();
    await progress.save(other, [part('c2', 300, 1), done('c4', 2)]);
    expect(await shown(other)).toEqual([['c2', 300]]);
    // слушает только выходящие новые уроки и дослушал последний — карточки нет, пока не выйдет следующий
    const follower = await newUser();
    await progress.save(follower, [done('c3', 1), done('c4', 2)]);
    expect(await shown(follower)).toEqual([]);
  });

  it('урок сразу в двух плейлистах — ведём по тому, который человек слушает', async () => {
    // «Бб»: p, x, q. «Аа» (идёт первым): x, y. Слушал p, потом x — значит, «Бб».
    const me = await newUser();
    await progress.save(me, [done('p', 1), done('x', 2)]);
    expect(await progress.continueWatching(me, 6)).toMatchObject([
      { slug: 'q', positionSec: 0, collection: { slug: 'bb' } },
    ]);
    // без других подсказок — первый по порядку плейлистов, как в плеере
    const other = await newUser();
    await progress.save(other, [done('x', 1)]);
    expect(await progress.continueWatching(other, 6)).toMatchObject([
      { slug: 'y', collection: { slug: 'aa' } },
    ]);
  });

  it('лекция и в плейлисте, и в аудиосерии — без других подсказок ведём по плейлисту', async () => {
    // Видео и аудио одной лекции — один урок; серия из Telegram повторяет плейлист
    // YouTube. Аудио слушают в Telegram, на сайте звучит видео: ведём по плейлисту,
    // даже если аудиосерия стоит раньше по порядку.
    const [teacher] = await db
      .insert(schema.users)
      .values({ role: 'teacher' })
      .returning({ id: schema.users.id });
    const items = await db
      .insert(schema.contentItems)
      .values(
        ['va1', 'va2'].map((slug) => ({
          type: 'lesson' as const,
          format: 'video' as const,
          slug,
          title: { ru: slug },
          status: 'published' as const,
          durationSec: 1000,
          verifiedBy: teacher!.id,
          verifiedAt: clock,
          publishedAt: clock,
        })),
      )
      .returning({ id: schema.contentItems.id });
    const cols = await db
      .insert(schema.collections)
      .values([
        {
          kind: 'audio_series' as const,
          slug: 'va-audio',
          title: { ru: 'Аудио' },
          position: 0,
          status: 'published' as const,
        },
        {
          kind: 'playlist' as const,
          slug: 'va-video',
          title: { ru: 'Видео' },
          position: 9,
          status: 'published' as const,
        },
      ])
      .returning({ id: schema.collections.id });
    await db.insert(schema.collectionItems).values(
      cols.flatMap((c) =>
        items.map((item, position) => ({
          collectionId: c.id,
          contentItemId: item.id,
          position,
        })),
      ),
    );
    const me = await newUser();
    await progress.save(me, [done('va1', 1)]);
    expect(await progress.continueWatching(me, 6)).toMatchObject([
      { slug: 'va2', positionSec: 0, collection: { slug: 'va-video' } },
    ]);
  });

  it('Shorts в «Продолжить» не попадают', async () => {
    const me = await newUser();
    await progress.save(me, [
      { slug: 'sh1', positionSec: 20, durationSec: 180, clientUpdatedAt: at(-30) },
    ]);
    expect(await shown(me)).toEqual([]);
  });

  it('Shorts внутри плейлиста «следующим» не считаются и место в цикле не сбивают', async () => {
    // «С Shorts»: m1, msh (Shorts), m2
    const me = await newUser();
    await progress.save(me, [done('m1', 1)]);
    expect(await shown(me)).toEqual([['m2', 0]]);
    // гость начал Shorts из плейлиста после урока — цикл всё равно ведёт к m2
    expect(
      (
        await resumeFrom(
          db,
          [
            { slug: 'msh', completed: false, positionSec: 20 },
            { slug: 'm1', completed: true, positionSec: 0 },
          ],
          6,
        )
      ).map((c) => c.slug),
    ).toEqual(['m2']);
  });

  it('скрытый цикл не ведёт дальше', async () => {
    const me = await newUser();
    await progress.save(me, [done('c1', 1)]);
    await db
      .update(schema.collections)
      .set({ status: 'draft' })
      .where(eq(schema.collections.id, cycleId));
    try {
      expect(await shown(me)).toEqual([]);
    } finally {
      await db
        .update(schema.collections)
        .set({ status: 'published' })
        .where(eq(schema.collections.id, cycleId));
    }
  });
});

describe('моменты', () => {
  it('добавить, увидеть, удалить; чужой момент удалить нельзя', async () => {
    const me = await newUser();
    const other = await newUser();
    const added = await progress.addBookmark(me, {
      slug: 'a',
      positionSec: 754,
      note: '  важно  ',
    });
    expect('id' in added).toBe(true);
    const id = (added as { id: string }).id;
    expect(await progress.listBookmarks(me)).toMatchObject([
      { slug: 'a', positionSec: 754, note: 'важно' },
    ]);
    expect(await progress.listBookmarks(other)).toEqual([]);
    expect(await progress.removeBookmark(other, id)).toBe(false);
    expect(await progress.removeBookmark(me, id)).toBe(true);
    expect(await progress.listBookmarks(me)).toEqual([]);
  });

  it('двойное нажатие сохраняет один момент, а другое место или заметка — новый', async () => {
    const me = await newUser();
    const add = (positionSec: number, note?: string) =>
      progress.addBookmark(me, { slug: 'a', positionSec, note });
    const [first, second] = await Promise.all([add(100), add(101)]);
    expect(second).toEqual(first);
    await add(110);
    await add(100, 'заметка');
    expect(await progress.listBookmarks(me)).toHaveLength(3);
    await db.update(schema.bookmarks).set({ createdAt: new Date(Date.now() - 60_000) });
    await add(100);
    expect(await progress.listBookmarks(me)).toHaveLength(4);
  });

  it('лимит моментов строгий и при одновременных запросах', async () => {
    const me = await newUser();
    const [a] = await db
      .select({ id: schema.contentItems.id })
      .from(schema.contentItems)
      .where(sqlSlug('a'));
    await db.insert(schema.bookmarks).values(
      Array.from({ length: 999 }, (_, i) => ({
        userId: me,
        contentItemId: a!.id,
        positionSec: i,
      })),
    );
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        progress.addBookmark(me, { slug: 'a', positionSec: 5000 + i * 10 }),
      ),
    );
    expect(results.filter((r) => 'id' in r)).toHaveLength(1);
    expect(results.filter((r) => 'error' in r && r.error === 'limit')).toHaveLength(4);
  });

  it('к черновику момент не добавляется; заметка обрезается до 280 символов', async () => {
    const me = await newUser();
    expect(await progress.addBookmark(me, { slug: 'draft', positionSec: 1 })).toEqual({
      error: 'not_found',
    });
    await progress.addBookmark(me, { slug: 'b', positionSec: 1, note: 'я'.repeat(500) });
    expect((await progress.listBookmarks(me))[0]?.note).toHaveLength(280);
  });
});

describe('isCompleted', () => {
  it.each([
    [{ positionSec: 970, durationSec: 1000 }, true],
    [{ positionSec: 950, durationSec: 1000 }, true],
    [{ positionSec: 500, durationSec: 1000 }, false],
    [{ positionSec: 10, durationSec: null, completed: true }, true],
    [{ positionSec: 10, durationSec: null }, false],
  ])('%o → %s', (e, expected) => expect(isCompleted(e)).toBe(expected));
});

function sqlSlug(slug: string) {
  return eq(schema.contentItems.slug, slug);
}
