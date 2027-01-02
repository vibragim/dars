import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { dateIn } from '@/lib/zone-time';
import { startTestDb } from '../test/db';
import {
  createNews,
  NEWS_PAGE_SIZE,
  PINNED_LIVES,
  PINNED_POLLS,
  type News,
  type NewsItem,
} from './news';
import { createNewsPosts, type NewsInput, type NewsPosts } from './news-posts';
import { createPolls, type PollActor, type Polls } from './polls';
import { createQuizzes, type Quizzes } from './quizzes';

/**
 * Лента «Новости»: ближайшие эфиры и открытые опросы сверху, ниже объявления,
 * прошедшие эфиры, завершённые опросы и тесты.
 */

let db: Database;
let stop: () => Promise<void>;
let polls: Polls;
let quizzes: Quizzes;
let news: News;
let posts: NewsPosts;
let teacher: PollActor;
let clock: Date;

const ZONE = 'Europe/Moscow';
const DAY = 86_400_000;

const ids = (items: NewsItem[]) =>
  items.map((i) => (i.kind === 'poll' ? i.poll.id : i.kind === 'quiz' ? i.quiz.id : i.post.id));

/** Опубликованная запись «Новостей»; эфир — через days дней в 19:30 по времени сайта. */
async function post(kind: 'announcement' | 'live', days = 1) {
  const input: NewsInput =
    kind === 'live'
      ? {
          kind,
          title: 'Эфир',
          body: '',
          link: null,
          startsOn: dateIn(ZONE, new Date(clock.getTime() + days * DAY)),
          startsTime: '19:30',
          platform: 'zoom',
        }
      : {
          kind,
          title: 'Объявление',
          body: 'Текст',
          link: null,
          startsOn: null,
          startsTime: null,
          platform: null,
        };
  const r = await posts.create(teacher, input, { publish: true, notify: false });
  if (!r.ok) throw new Error(`post: ${JSON.stringify(r)}`);
  return r.id;
}

async function poll(open = true) {
  const r = await polls.create(
    teacher,
    { question: 'Вопрос?', options: ['Да', 'Нет'], multiple: false, place: null, closesOn: null },
    { publish: true },
  );
  if (!r.ok) throw new Error('poll');
  if (!open) await polls.close(teacher, r.id);
  return r.id;
}

async function quiz(publish = true) {
  const r = await quizzes.create(
    teacher,
    {
      title: 'Тест',
      intro: null,
      place: null,
      questions: [
        {
          text: 'Месяц поста?',
          explanation: null,
          options: [
            { text: 'Рамадан', correct: true },
            { text: 'Шаабан', correct: false },
          ],
        },
      ],
    },
    { publish },
  );
  if (!r.ok) throw new Error('quiz');
  return r.id;
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = { userId: u!.id, role: 'teacher' };
  await db.insert(schema.siteSettings).values({ key: 'site.time_zone', value: ZONE });
});
afterAll(async () => stop?.());

beforeEach(async () => {
  polls = createPolls({ db, authSecret: 's'.repeat(48) });
  quizzes = createQuizzes({ db });
  clock = new Date();
  posts = createNewsPosts({ db, now: () => clock });
  news = createNews({ db, polls, quizzes, posts });
  await db.execute(sql`DELETE FROM polls`);
  await db.execute(sql`DELETE FROM quizzes`);
  await db.execute(sql`DELETE FROM news_posts`);
  await db.execute(sql`DELETE FROM feature_flags`);
});

describe('лента', () => {
  it('открытые опросы — сверху; ниже завершённые опросы и тесты, новые первыми', async () => {
    const closed = await poll(false);
    const test = await quiz();
    const open = await poll();
    await quiz(false); // черновик
    const page = await news.feed(null, { page: 1 });
    expect(page.pinned.map((p) => p.id)).toEqual([open]);
    expect(ids(page.items)).toEqual([test, closed]);
    expect(page.pages).toBe(1);
  });

  it('по страницам; закреплённые — только на первой', async () => {
    await poll();
    for (let i = 0; i < NEWS_PAGE_SIZE + 1; i++) await quiz();
    const first = await news.feed(null, { page: 1 });
    expect([first.pinned.length, first.items.length, first.pages]).toEqual([1, NEWS_PAGE_SIZE, 2]);
    const second = await news.feed(null, { page: 2 });
    expect([second.pinned.length, second.items.length, second.pages]).toEqual([0, 1, 2]);
  });

  it('открытых опросов больше, чем закрепляется, — остальные в ленте, никто не теряется', async () => {
    const all: string[] = [];
    for (let i = 0; i < PINNED_POLLS + 1; i++) all.push(await poll());
    const page = await news.feed(null, { page: 1 });
    expect(page.pinned).toHaveLength(PINNED_POLLS);
    // самый старый открытый — в ленте
    expect(ids(page.items)).toEqual([all[0]]);
    const shown = new Set([...page.pinned.map((p) => p.id), ...ids(page.items)]);
    expect(all.every((id) => shown.has(id))).toBe(true);
    expect(page.pages).toBe(1);
  });

  it('завершённый опрос — в ленте по дате завершения: итоги тоже новость', async () => {
    const older = await poll();
    const test = await quiz();
    await polls.close(teacher, older);
    expect(ids((await news.feed(null, { page: 1 })).items)).toEqual([older, test]);
  });

  it('выключенный модуль убирает свою часть ленты', async () => {
    await poll();
    const closed = await poll(false);
    const test = await quiz();
    await db.insert(schema.featureFlags).values({ key: 'polls', enabled: false });
    let page = await news.feed(null, { page: 1 });
    expect([page.pinned, ids(page.items)]).toEqual([[], [test]]);
    await db.execute(sql`UPDATE feature_flags SET enabled = true WHERE key = 'polls'`);
    await db.insert(schema.featureFlags).values({ key: 'quizzes', enabled: false });
    page = await news.feed(null, { page: 1 });
    expect(ids(page.items)).toEqual([closed]);
  });
});

describe('объявления и эфиры в ленте', () => {
  it('ближайшие эфиры — над лентой; объявления и прошедшие эфиры — в ленте', async () => {
    const past = await post('live', 1);
    const note = await post('announcement');
    const test = await quiz();
    const soon = await post('live', 3);
    // прошло два дня: первый эфир уже прошёл, второй ещё впереди
    clock = new Date(clock.getTime() + 2 * DAY);
    const page = await news.feed(null, { page: 1 });
    expect(page.lives.map((l) => [l.id, l.live])).toEqual([[soon, 'upcoming']]);
    expect(ids(page.items)).toEqual([test, note, past]);
    expect(page.pages).toBe(1);
  });

  it('ближайших эфиров больше, чем закрепляется, — остальные в ленте', async () => {
    const all: string[] = [];
    for (let i = 1; i <= PINNED_LIVES + 1; i++) all.push(await post('live', i));
    const page = await news.feed(null, { page: 1 });
    expect(page.lives.map((l) => l.id)).toEqual(all.slice(0, PINNED_LIVES));
    expect(ids(page.items)).toEqual([all[PINNED_LIVES]]);
    // на второй странице закреплённых нет, но и в ленте их не повторить
    expect((await news.feed(null, { page: 2 })).lives).toEqual([]);
  });

  it('выключенные «Эфиры» убирают эфиры; выключенные «Новости» — все записи', async () => {
    const stream = await post('live');
    const note = await post('announcement');
    const test = await quiz();
    await db.insert(schema.featureFlags).values({ key: 'live', enabled: false });
    let page = await news.feed(null, { page: 1 });
    expect([page.lives, ids(page.items)]).toEqual([[], [test, note]]);
    await db.insert(schema.featureFlags).values({ key: 'news', enabled: false });
    page = await news.feed(null, { page: 1 });
    expect([page.lives, ids(page.items)]).toEqual([[], [test]]);
    await db.execute(sql`DELETE FROM feature_flags`);
    expect((await news.feed(null, { page: 1 })).lives.map((l) => l.id)).toEqual([stream]);
  });
});

describe('«Что нового» на Главной', () => {
  it('сначала ближайшие эфиры, потом свежие объявления; прошедшие эфиры — нет', async () => {
    const past = await post('live', 1);
    const note = await post('announcement');
    const soon = await post('live', 3);
    clock = new Date(clock.getTime() + 2 * DAY);
    const open = await poll();
    expect(ids(await news.highlights(null, { days: 14, limit: 4 }))).toEqual([soon, open, note]);
    expect(ids(await news.highlights(null, { days: 14, limit: 1 }))).toEqual([soon, open, note]);
    expect(ids(await news.highlights(null, { days: 14, limit: 4 }))).not.toContain(past);
  });

  it('открытые опросы — все, тестов последних дней — не больше заданного', async () => {
    const old = await quiz();
    // время публикации ставит база; для проверки — сдвиг в обход её правила
    await db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE quizzes DISABLE TRIGGER quizzes_guard`);
      await tx.execute(
        sql`UPDATE quizzes SET published_at = now() - interval '20 days' WHERE id = ${old}`,
      );
      await tx.execute(sql`ALTER TABLE quizzes ENABLE TRIGGER quizzes_guard`);
    });
    await poll(false);
    const open = await poll();
    const fresh = await quiz();
    expect(ids(await news.highlights(null, { days: 14, limit: 3 }))).toEqual([fresh, open]);
    const newer = await quiz();
    const more = [await poll(), await poll()];
    // эфиры, объявления и тесты не вытесняют опросы (ADR 0019)
    const shown = ids(await news.highlights(null, { days: 14, limit: 1 }));
    expect(shown).toEqual([...more.reverse(), newer, open]);
  });
});

describe('карта сайта', () => {
  it('опубликованные записи, опросы и тесты; выключенный модуль — без его страниц', async () => {
    const note = await post('announcement');
    const open = await poll();
    const test = await quiz();
    await quiz(false);
    const paths = async () => (await news.sitemap()).map((p) => p.path).sort();
    expect(await paths()).toEqual([`/news/${note}`, `/polls/${open}`, `/tests/${test}`].sort());
    await db.insert(schema.featureFlags).values({ key: 'polls', enabled: false });
    expect(await paths()).toEqual([`/news/${note}`, `/tests/${test}`].sort());
  });
});
