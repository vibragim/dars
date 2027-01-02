import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createLessonStats, createOncePerHour } from './lesson-stats';

const { contentItems, contentStats } = schema;
let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let clock = new Date('2026-12-23T10:00:00Z');
const stats = () =>
  createLessonStats(db, { timeZone: async () => 'Europe/Moscow', now: () => clock });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = u!.id;
});
afterAll(async () => stop?.());
beforeEach(async () => {
  await db.delete(contentItems);
  clock = new Date('2026-12-23T10:00:00Z');
});

async function lesson(slug: string, published = true) {
  const [row] = await db
    .insert(contentItems)
    .values({
      type: 'lesson',
      format: 'video',
      slug,
      title: { ru: slug },
      ...(published
        ? { status: 'published', publishedAt: clock, verifiedBy: teacher, verifiedAt: clock }
        : {}),
    })
    .returning({ id: contentItems.id });
  return row!.id;
}

describe('счётчики уроков без имён', () => {
  it('складывает начала и окончания по дням', async () => {
    const id = await lesson('a');
    await stats().record('a', 'start');
    await stats().record('a', 'start');
    await stats().record('a', 'finish');
    expect(await stats().lesson(id)).toEqual({ starts: 2, finishes: 1 });
  });

  it('черновик и неизвестный адрес не считаются', async () => {
    const id = await lesson('draft', false);
    await stats().record('draft', 'start');
    await stats().record('нет-такого', 'start');
    expect(await stats().lesson(id)).toEqual({ starts: 0, finishes: 0 });
    expect(await db.select().from(contentStats)).toEqual([]);
  });

  it('день — по часам сайта, старше 30 дней в сумму не входит', async () => {
    const id = await lesson('a');
    clock = new Date('2026-12-23T22:30:00Z'); // в Москве уже 24-е
    await stats().record('a', 'start');
    expect((await db.select().from(contentStats))[0]!.day).toBe('2026-12-24');
    clock = new Date('2027-01-22T10:00:00Z');
    expect((await stats().lesson(id)).starts).toBe(1);
    clock = new Date('2027-01-23T10:00:00Z');
    expect((await stats().lesson(id)).starts).toBe(0);
  });

  it('чаще всего слушают — сверху', async () => {
    await lesson('a');
    await lesson('b');
    await stats().record('a', 'start');
    await stats().record('b', 'start');
    await stats().record('b', 'start');
    expect((await stats().top()).map((r) => [r.title.ru, r.starts])).toEqual([
      ['b', 2],
      ['a', 1],
    ]);
  });

  it('в таблице нет ничего о слушателе', () => {
    expect(Object.keys(getTableColumns(contentStats)).sort()).toEqual([
      'contentItemId',
      'day',
      'finishes',
      'starts',
    ]);
  });

  it('повтор в течение часа не считается', () => {
    let t = 0;
    const once = createOncePerHour(() => t);
    expect(once('x')).toBe(true);
    t = 3_599_000;
    expect(once('x')).toBe(false);
    expect(once('y')).toBe(true);
    t = 3_600_000;
    expect(once('x')).toBe(true);
  });
});
