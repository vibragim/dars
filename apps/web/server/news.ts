import { sql, type SQL } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { moduleOn } from './modules';
import type { NewsPosts, NewsPostView } from './news-posts';
import type { PollActor, PollView, Polls } from './polls';
import type { QuizCard, Quizzes } from './quizzes';
import { withCleanErrors } from './service-failure';

const { newsPosts, polls, quizzes } = schema;

/**
 * Лента «Новости» (ТЗ: объявления, расписание, анонсы эфиров, опросы и тесты;
 * активный опрос закреплён сверху). Сверху — эфиры, которые скоро начнутся или
 * идут, и открытые опросы; ниже — объявления, прошедшие эфиры, завершённые
 * опросы и тесты, новые первыми.
 */

export const NEWS_PAGE_SIZE = 20;

/** Сколько открытых опросов закреплено сверху; остальные открытые — в ленте. */
export const PINNED_POLLS = 10;

/** Сколько ближайших эфиров закреплено сверху; остальные — в ленте. */
export const PINNED_LIVES = 5;

export type NewsItem =
  | { kind: 'poll'; poll: PollView }
  | { kind: 'quiz'; quiz: QuizCard }
  | { kind: 'post'; post: NewsPostView };

type Deps = { db: Database; polls: Polls; quizzes: Quizzes; posts: NewsPosts };
type Parts = { polls: SQL | null; quizzes: SQL | null; posts: SQL | null };

export function createNews({
  db,
  polls: pollService,
  quizzes: quizService,
  posts: postService,
}: Deps) {
  /** Опросы, тесты и записи по порядку строк ленты. */
  async function resolve(
    actor: PollActor | null,
    rows: ReadonlyArray<{ kind: string; id: string }>,
  ): Promise<NewsItem[]> {
    const idsOf = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.id);
    const [views, cards, posts] = await Promise.all([
      pollService.views(actor, idsOf('poll')),
      quizService.cards(actor, idsOf('quiz')),
      postService.views(idsOf('post')),
    ]);
    const poll = new Map(views.map((v) => [v.id, v]));
    const quiz = new Map(cards.map((c) => [c.id, c]));
    const post = new Map(posts.map((p) => [p.id, p]));
    return rows.flatMap((r): NewsItem[] => {
      const p = r.kind === 'poll' ? poll.get(r.id) : undefined;
      if (p) return [{ kind: 'poll', poll: p }];
      const q = r.kind === 'quiz' ? quiz.get(r.id) : undefined;
      if (q) return [{ kind: 'quiz', quiz: q }];
      const n = r.kind === 'post' ? post.get(r.id) : undefined;
      return n ? [{ kind: 'post', post: n }] : [];
    });
  }

  /** Записи «Новостей» в ленте: объявления, а при включённых «Эфирах» — и эфиры. */
  function postsWhere(on: { news: boolean; live: boolean }, extra: SQL | null): SQL | null {
    if (!on.news) return null;
    const kinds = on.live ? sql`TRUE` : sql`${newsPosts.kind} = 'announcement'`;
    return sql`${newsPosts.status} = 'published' AND ${kinds}${extra ? sql` AND ${extra}` : sql``}`;
  }

  /**
   * Записи ленты: части выключенных модулей не входят. Опрос стоит по дате
   * завершения, если завершён (итоги — тоже новость), иначе — по дате публикации.
   */
  async function timeline(parts: Parts, limit: number, offset: number) {
    const pollAt = sql`CASE WHEN ${polls.closesAt} IS NOT NULL AND ${polls.closesAt} <= now() THEN ${polls.closesAt} ELSE ${polls.publishedAt} END`;
    // прошедший эфир — по времени начала: он и есть новость дня, ссылка на запись — там же
    const postAt = sql`CASE WHEN ${newsPosts.startsAt} IS NOT NULL AND ${newsPosts.startsAt} <= now() THEN greatest(${newsPosts.startsAt}, ${newsPosts.publishedAt}) ELSE ${newsPosts.publishedAt} END`;
    const selects = [
      parts.polls &&
        sql`SELECT 'poll' AS kind, ${polls.id} AS id, ${pollAt} AS at FROM ${polls} WHERE ${parts.polls}`,
      parts.quizzes &&
        sql`SELECT 'quiz' AS kind, ${quizzes.id} AS id, ${quizzes.publishedAt} AS at FROM ${quizzes} WHERE ${parts.quizzes}`,
      parts.posts &&
        sql`SELECT 'post' AS kind, ${newsPosts.id} AS id, ${postAt} AS at FROM ${newsPosts} WHERE ${parts.posts}`,
    ].filter((s): s is SQL => Boolean(s));
    if (selects.length === 0) return [];
    const { rows } = await db.execute<{ kind: string; id: string; at: string }>(sql`
      SELECT kind, id, extract(epoch FROM at)::float8 AS at FROM (${sql.join(selects, sql` UNION ALL `)}) feed
       ORDER BY at DESC, id DESC
       LIMIT ${limit} OFFSET ${offset}`);
    return rows;
  }

  /** Сколько записей в ленте — для «Страница 2 из 5». */
  async function count(parts: Parts): Promise<number> {
    const counts = [
      parts.polls && sql`(SELECT count(*) FROM ${polls} WHERE ${parts.polls})`,
      parts.quizzes && sql`(SELECT count(*) FROM ${quizzes} WHERE ${parts.quizzes})`,
      parts.posts && sql`(SELECT count(*) FROM ${newsPosts} WHERE ${parts.posts})`,
    ].filter((s): s is SQL => Boolean(s));
    if (counts.length === 0) return 0;
    const { rows } = await db.execute<{ n: number }>(
      sql`SELECT (${sql.join(counts, sql` + `)})::int AS n`,
    );
    return Number(rows[0]?.n ?? 0);
  }

  async function enabled() {
    const [p, q, posts] = await Promise.all([
      moduleOn(db, 'polls'),
      moduleOn(db, 'quizzes'),
      postService.modules(),
    ]);
    return { polls: p, quizzes: q, ...posts };
  }

  /** Строки ленты, кроме этих id (они уже закреплены сверху). */
  const except = (ids: readonly string[]): SQL | null =>
    ids.length > 0
      ? sql`${newsPosts.id} NOT IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : null;

  return withCleanErrors('news', {
    /**
     * Страница ленты. На первой странице сверху — ближайшие эфиры (до
     * PINNED_LIVES) и самые новые открытые опросы (до PINNED_POLLS); ниже —
     * остальное, новые первыми.
     */
    async feed(
      actor: PollActor | null,
      opts: { page: number },
    ): Promise<{ lives: NewsPostView[]; pinned: PollView[]; items: NewsItem[]; pages: number }> {
      const page = Math.max(1, Math.floor(opts.page));
      const on = await enabled();
      // ближайшие эфиры — над лентой; на всех страницах их в ленте нет
      const lives = await postService.upcoming(PINNED_LIVES);
      // закреплённые — те же, что вернёт pollService.open: новые открытые первыми
      const pinnedIds = sql`SELECT p.id FROM ${polls} p
         WHERE p.status = 'published' AND (p.closes_at IS NULL OR p.closes_at > now())
         ORDER BY p.published_at DESC, p.id DESC
         LIMIT ${PINNED_POLLS}`;
      const parts = {
        polls: on.polls
          ? sql`${polls.status} = 'published' AND ${polls.id} NOT IN (${pinnedIds})`
          : null,
        quizzes: on.quizzes ? sql`${quizzes.status} = 'published'` : null,
        posts: postsWhere(on, except(lives.map((l) => l.id))),
      };
      const [rows, total] = await Promise.all([
        timeline(parts, NEWS_PAGE_SIZE, (page - 1) * NEWS_PAGE_SIZE),
        count(parts),
      ]);
      const [pinned, items] = await Promise.all([
        page === 1 ? pollService.open(actor, PINNED_POLLS) : Promise.resolve([]),
        resolve(actor, rows),
      ]);
      return {
        lives: page === 1 ? lives : [],
        pinned,
        items,
        pages: Math.max(1, Math.ceil(total / NEWS_PAGE_SIZE)),
      };
    },

    /**
     * Для «Что нового» на Главной: сначала эфиры, которые скоро начнутся или
     * идут, потом открытые опросы, тесты и объявления последних дней, новые первыми.
     * limit — у каждого вида свой: эфиры и объявления не вытесняют опросы и тесты
     * (ADR 0019). Открытых опросов — столько же, сколько закреплено в «Новостях».
     */
    async highlights(
      actor: PollActor | null,
      opts: { days: number; limit: number },
    ): Promise<NewsItem[]> {
      const on = await enabled();
      const since = sql`now() - make_interval(days => ${Math.max(1, Math.floor(opts.days))})`;
      const lives = await postService.upcoming(opts.limit);
      const none = { polls: null, quizzes: null, posts: null };
      const parts = await Promise.all([
        timeline(
          {
            ...none,
            polls: on.polls
              ? sql`${polls.status} = 'published' AND (${polls.closesAt} IS NULL OR ${polls.closesAt} > now())`
              : null,
          },
          PINNED_POLLS,
          0,
        ),
        timeline(
          {
            ...none,
            quizzes: on.quizzes
              ? sql`${quizzes.status} = 'published' AND ${quizzes.publishedAt} >= ${since}`
              : null,
          },
          opts.limit,
          0,
        ),
        timeline(
          {
            ...none,
            posts: postsWhere(
              { news: on.news, live: false },
              sql`${newsPosts.publishedAt} >= ${since}`,
            ),
          },
          opts.limit,
          0,
        ),
      ]);
      const rows = parts.flat().sort((x, y) => Number(y.at) - Number(x.at));
      return [
        ...lives.map((post): NewsItem => ({ kind: 'post', post })),
        ...(await resolve(actor, rows)),
      ];
    },

    /**
     * Для карты сайта: опросы, тесты и записи включённых модулей. Дата — день, а не
     * миллисекунда.
     */
    async sitemap(): Promise<Array<{ path: string; updatedAt: Date }>> {
      const on = await enabled();
      const all = await timeline(
        {
          polls: on.polls ? sql`${polls.status} = 'published'` : null,
          quizzes: on.quizzes ? sql`${quizzes.status} = 'published'` : null,
          posts: postsWhere(on, null),
        },
        10_000,
        0,
      );
      const section: Record<string, string> = { poll: 'polls', quiz: 'tests', post: 'news' };
      return all.map((r) => ({
        path: `/${section[r.kind]}/${r.id}`,
        updatedAt: new Date(new Date(Number(r.at) * 1000).toISOString().slice(0, 10)),
      }));
    },
  });
}

export type News = ReturnType<typeof createNews>;
