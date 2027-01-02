import { randomUUID } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import {
  can,
  cleanMultiline,
  pickText,
  textLength,
  type Locale,
  type LocalizedText,
  type Permission,
  type Role,
} from '@it/shared';
import { audit } from './audit';
import { effectiveRole } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { mainLocale } from './main-locale';
import { pgCode } from './pg-error';
import { ANSWER_MAX, QUESTION_MAX, QUESTION_MIN } from '@/lib/question-limits';
import { createLimiter } from './rate-limit';
import { authorLookup, sealAuthor, type AuthorPublicKey } from './question-crypto';

const {
  questions,
  answers,
  questionTopics,
  questionAuthorLinks,
  questionNotifications,
  authIdentities,
  users,
  siteSettings,
  featureFlags,
} = schema;

/**
 * Вопросы преподавателю (ADR 0018).
 *
 * Автор всегда скрыт. Ни один метод не возвращает id автора, его email, метку
 * author_lookup или конверт: «Мои вопросы» ищутся по метке, которую сервис
 * вычисляет сам из id вошедшего. Вопрос не пишется в журнал действий: запись
 * «кто спросил» связала бы автора с вопросом. Журнал получают только действия
 * команды (ответ, отклонение, темы, приём вопросов).
 *
 * Права проверяются здесь же по матрице (packages/shared/src/permissions.ts),
 * а не только в обработчиках: question.ask — вошедшим, question.moderate —
 * преподавателю и модератору, question.answer — только преподавателю.
 */

export { ANSWER_MAX, QUESTION_MAX, QUESTION_MIN };
/** Защита от потока: столько вопросов от одного автора за окно. Общего лимита нет (ТЗ). */
export const ASK_LIMIT = { max: 3, windowMs: 10 * 60_000 } as const;
/** Ответов и вопросов на странице списка. */
export const PAGE_SIZE = 20;

export type QuestionActor = { userId: string; role: Role };

/** Кто действует: член команды без пройденного TOTP — с правами слушателя. */
export const questionActor = (user: SessionUser): QuestionActor => ({
  userId: user.userId,
  role: effectiveRole(user),
});

type Fail<E extends string> = { ok: false; error: E };

export type Intake = {
  /** Модуль «Вопросы» включён в конструкторе. */
  module: boolean;
  /** Приём открыт (с учётом даты, с которой он открывается сам). */
  open: boolean;
  /** Закрыт до этой даты (ГГГГ-ММ-ДД, часовой пояс сайта); null — без даты или открыт. */
  until: string | null;
  /** Есть открытый ключ для конверта; без него вопрос не сохранить. */
  configured: boolean;
};
export const accepting = (i: Intake) => i.module && i.open && i.configured;

export type AskError =
  /** Вопрос из этой формы уже дошёл, а текст с тех пор поменяли. */
  | 'already_sent'
  /** Ключ занят не этим человеком: форма возьмёт новый и отправит ещё раз. */
  | 'key_taken'
  | 'forbidden'
  | 'module_off'
  | 'not_configured'
  | 'closed'
  | 'too_short'
  | 'too_long'
  | 'unverified'
  | 'too_many';

export type MyQuestion = {
  id: string;
  body: string;
  /** С точностью до часа. */
  askedAt: Date;
  status: 'waiting' | 'answered' | 'declined';
  answer: { number: number | null; body: string; public: boolean } | null;
};

export type AnswerCard = {
  number: number;
  questionText: string;
  topic: string | null;
  publishedAt: Date;
};
export type PublicAnswer = AnswerCard & { body: string; topicId: string | null };
export type Topic = { id: string; title: string };

export type InboxStatus = 'new' | 'answered' | 'rejected';
export type InboxItem = {
  id: string;
  body: string;
  askedAt: Date;
  status: InboxStatus;
  answer: { id: string; number: number | null; visibility: 'public' | 'private' } | null;
};
export type AnswerDraft = {
  visibility: 'public' | 'private';
  body: string;
  /** Текст вопроса для читателей; по умолчанию — текст автора. */
  questionText?: string | undefined;
  topicId?: string | null | undefined;
};
export type AnswerPatch = Partial<AnswerDraft>;
export type TeamAnswer = {
  id: string;
  number: number | null;
  visibility: 'public' | 'private';
  questionText: string;
  body: string;
  topicId: string | null;
  /** Сколько вопросов связано с ответом. */
  questions: number;
  /** Версия ответа: каждое сохранение подтверждает его заново. */
  version: Date;
};

type Deps = {
  db: Database;
  /** AUTH_SECRET: из него выводится ключ метки «Мои вопросы». */
  authSecret: string;
  /** Открытый ключ конверта; null — приём вопросов не настроен. */
  publicKey: AuthorPublicKey | null;
  now?: () => Date;
};

/** Дата «сегодня» в часовом поясе сайта: ГГГГ-ММ-ДД. */
const dateIn = (zone: string, at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at);

/** % и _ в LIKE — буквально. */
const likeEscape = (raw: string) => raw.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Сбой базы без текста запроса и его параметров. drizzle кладёт их в текст
 * ошибки, а Next печатает ошибку в журнал сервера: там оказались бы текст
 * вопроса, метка автора и конверт. Остаются название метода и код PostgreSQL.
 */
export class QuestionsFailure extends Error {
  override readonly name = 'QuestionsFailure';
  constructor(
    readonly operation: string,
    readonly code: string | undefined,
  ) {
    super(`questions.${operation} failed${code ? ` (${code})` : ''}`);
  }
}

type AsyncMethods = Record<string, (...args: never[]) => Promise<unknown>>;

/** Любая ошибка метода — QuestionsFailure: исходная (с параметрами) дальше не идёт. */
function withCleanErrors<T extends AsyncMethods>(methods: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, method] of Object.entries(methods)) {
    wrapped[name] = async (...args: never[]) => {
      try {
        return await method(...args);
      } catch (error) {
        throw new QuestionsFailure(name, pgCode(error));
      }
    };
  }
  return wrapped as T;
}

export function createQuestions(deps: Deps) {
  const { db, authSecret, publicKey } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createLimiter(ASK_LIMIT.max, ASK_LIMIT.windowMs, () => now().getTime());
  const lookupOf = (userId: string) => authorLookup(authSecret, userId);
  const allowed = (actor: QuestionActor, permission: Permission) => can(actor.role, permission);

  /** Раздел вопросов включён (флаг questions; нет флага — включён). */
  async function moduleOn(): Promise<boolean> {
    const [flag] = await db
      .select({ enabled: featureFlags.enabled })
      .from(featureFlags)
      .where(eq(featureFlags.key, 'questions'));
    return flag?.enabled ?? true;
  }

  /**
   * Вопрос виден команде, когда закончился час, в который его задали: время
   * вопроса округлено до часа, и по появлению во «входящих» точнее его не узнать.
   * До этого для команды вопроса нет — ни в списке, ни для действий по id. Час —
   * по UTC, как у created_at: усечение по поясу соединения в поясах со сдвигом
   * на полчаса (Индия) открыло бы вопрос раньше конца его часа.
   */
  const settled = () =>
    sql`${questions.createdAt} < date_trunc('hour', ${now().toISOString()}::timestamptz, 'UTC')`;

  async function intake(): Promise<Intake> {
    const [settings, module] = [
      parseSiteSettings(
        await db
          .select()
          .from(siteSettings)
          .where(inArray(siteSettings.key, ['questions.intake', 'site.time_zone'])),
      ),
      await moduleOn(),
    ];
    const { open, until } = settings['questions.intake'];
    // «закрыт до 10 января» — с 10 января по времени сайта приём открыт сам
    const reopened = !open && until !== null && dateIn(settings['site.time_zone'], now()) >= until;
    return {
      module,
      open: open || reopened,
      until: open || reopened ? null : until,
      configured: publicKey !== null,
    };
  }

  async function hasVerifiedEmail(userId: string): Promise<boolean> {
    const [row] = await db
      .select({ id: authIdentities.id })
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(
        and(
          eq(authIdentities.userId, userId),
          isNotNull(authIdentities.email),
          isNotNull(authIdentities.emailVerifiedAt),
          eq(users.status, 'active'),
          isNull(users.deletedAt),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /**
   * Названия тем по id. Внутри транзакции передавать её (tx): запрос через пул,
   * пока транзакция держит своё соединение, при наплыве займёт пул целиком, и
   * все такие запросы будут ждать друг друга до тайм-аута пула.
   */
  async function topicTitles(
    ids: Array<string | null>,
    q: Pick<Database, 'select'> = db,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => id !== null))];
    if (unique.length === 0) return new Map();
    const main = await mainLocale(q);
    const rows = await q
      .select({ id: questionTopics.id, title: questionTopics.title })
      .from(questionTopics)
      .where(inArray(questionTopics.id, unique));
    return new Map(rows.map((r) => [r.id, pickText(r.title, main, main)]));
  }

  /** Новый вопрос стал отвеченным: письмо автору, если он его просил (есть конверт). */
  async function queueNotice(tx: Pick<Database, 'execute'>, questionId: string): Promise<void> {
    await tx.execute(sql`
      INSERT INTO question_notifications (question_id)
      SELECT question_id FROM question_author_links WHERE question_id = ${questionId}
      ON CONFLICT DO NOTHING`);
  }

  function cleanAnswer(input: { body?: string | undefined; questionText?: string | undefined }) {
    const body = input.body === undefined ? undefined : cleanMultiline(input.body);
    const questionText =
      input.questionText === undefined ? undefined : cleanMultiline(input.questionText);
    if (body !== undefined && (body === '' || textLength(body) > ANSWER_MAX)) return 'bad_answer';
    if (
      questionText !== undefined &&
      (questionText === '' || textLength(questionText) > QUESTION_MAX)
    )
      return 'bad_question_text';
    return { body, questionText };
  }

  /** Есть ли уже тема с таким названием: «История» и «история» — одна и та же. */
  async function topicTaken(
    tx: Pick<Database, 'execute' | 'select'>,
    main: Locale,
    title: string,
    except?: string,
  ): Promise<boolean> {
    // две одинаковые темы разом (двойное нажатие) — по очереди
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('question-topics'))`);
    const rows = await tx
      .select({ id: questionTopics.id, title: questionTopics.title })
      .from(questionTopics);
    const key = (value: string) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
    return rows.some((r) => r.id !== except && key(pickText(r.title, main, main)) === key(title));
  }

  async function topicExists(topicId: string | null | undefined): Promise<boolean> {
    if (!topicId) return true;
    const [row] = await db
      .select({ id: questionTopics.id })
      .from(questionTopics)
      .where(eq(questionTopics.id, topicId));
    return Boolean(row);
  }

  return withCleanErrors({
    intake,

    /** Задать вопрос. notify: false — письма об ответе не будет, и конверт не хранится вовсе. */
    async ask(
      actor: QuestionActor,
      text: string,
      opts: { notify: boolean; key?: string | undefined },
    ): Promise<{ ok: true; id: string } | (Fail<AskError> & { retryAfterSec?: number })> {
      if (!allowed(actor, 'question.ask')) return { ok: false, error: 'forbidden' };
      const body = cleanMultiline(text);
      const length = textLength(body);
      if (length < QUESTION_MIN) return { ok: false, error: 'too_short' };
      if (length > QUESTION_MAX) return { ok: false, error: 'too_long' };
      const state = await intake();
      if (!state.module) return { ok: false, error: 'module_off' };
      if (!state.configured || !publicKey) return { ok: false, error: 'not_configured' };
      if (!state.open) return { ok: false, error: 'closed' };
      if (!(await hasVerifiedEmail(actor.userId))) return { ok: false, error: 'unverified' };
      const lookup = lookupOf(actor.userId);
      // повтор после обрыва связи: первый вопрос с этим ключом дошёл. Галочку
      // «сообщить на почту» могли с тех пор переставить — верна последняя.
      const sent = async (): Promise<{ ok: true; id: string } | Fail<'already_sent'> | null> => {
        const key = opts.key;
        if (!key) return null;
        return db.transaction(async (tx) => {
          const [row] = await tx
            .select({ body: questions.body, status: questions.status })
            .from(questions)
            .where(and(eq(questions.id, key), eq(questions.authorLookup, lookup)))
            .for('update');
          if (!row) return null;
          if (row.body !== body) return { ok: false, error: 'already_sent' } as const;
          if (!opts.notify) {
            await tx.delete(questionAuthorLinks).where(eq(questionAuthorLinks.questionId, key));
          } else if (row.status === 'new') {
            await tx
              .insert(questionAuthorLinks)
              .values({ questionId: key, sealed: sealAuthor(publicKey, actor.userId, key) })
              .onConflictDoNothing();
          }
          return { ok: true, id: key } as const;
        });
      };
      const before = await sent();
      if (before) return before;
      const taken = limiter.take(lookup);
      if (taken !== true) return { ok: false, error: 'too_many', retryAfterSec: taken };

      const id = opts.key ?? randomUUID();
      const sealed = opts.notify ? sealAuthor(publicKey, actor.userId, id) : null;
      try {
        await db.transaction(async (tx) => {
          await tx.insert(questions).values({ id, body, authorLookup: lookup });
          if (sealed) await tx.insert(questionAuthorLinks).values({ questionId: id, sealed });
        });
      } catch (error) {
        limiter.refund(lookup); // вопрос не записан: попытка не в счёт (ADR 0018)
        if (!opts.key || pgCode(error) !== '23505') throw error;
        // оба запроса шли одновременно — или ключ остался от того, кто сидел здесь раньше
        return (await sent()) ?? { ok: false, error: 'key_taken' };
      }
      return { ok: true, id };
    },

    /** Может ли человек задать вопрос: вошёл, аккаунт действует, почта подтверждена. */
    async canAsk(actor: QuestionActor): Promise<boolean> {
      return allowed(actor, 'question.ask') && (await hasVerifiedEmail(actor.userId));
    },

    /** «Мои вопросы»: только вопросы вошедшего, по его метке. */
    async mine(actor: QuestionActor): Promise<MyQuestion[]> {
      if (!allowed(actor, 'question.ask')) return [];
      const rows = await db
        .select({
          id: questions.id,
          body: questions.body,
          status: questions.status,
          askedAt: questions.createdAt,
          answerNumber: answers.number,
          answerBody: answers.body,
          visibility: answers.visibility,
        })
        .from(questions)
        .leftJoin(answers, eq(answers.id, questions.answerId))
        .where(eq(questions.authorLookup, lookupOf(actor.userId)))
        .orderBy(desc(questions.createdAt), asc(questions.id))
        .limit(100);
      return rows.map((r) => ({
        id: r.id,
        body: r.body,
        askedAt: r.askedAt,
        status: r.status === 'new' ? 'waiting' : r.status === 'answered' ? 'answered' : 'declined',
        answer:
          r.status === 'answered' && r.answerBody !== null
            ? {
                public: r.visibility === 'public',
                number: r.visibility === 'public' ? r.answerNumber : null,
                body: r.answerBody,
              }
            : null,
      }));
    },

    /** Автор убирает свой вопрос, пока на него не ответили. */
    async withdraw(actor: QuestionActor, id: string): Promise<{ ok: true } | Fail<'not_found'>> {
      if (!allowed(actor, 'question.ask')) return { ok: false, error: 'not_found' };
      const gone = await db
        .delete(questions)
        .where(
          and(
            eq(questions.id, id),
            eq(questions.authorLookup, lookupOf(actor.userId)),
            inArray(questions.status, ['new', 'rejected']),
          ),
        )
        .returning({ id: questions.id });
      return gone.length > 0 ? { ok: true } : { ok: false, error: 'not_found' };
    },

    /** «Возможно, ответ уже есть»: до 3 опубликованных ответов на похожий вопрос. */
    async similar(text: string, limit = 3, excludeNumber?: number): Promise<AnswerCard[]> {
      const q = cleanMultiline(text).slice(0, 500);
      if (textLength(q) < QUESTION_MIN) return [];
      if (!(await moduleOn())) return [];
      return db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
        await tx.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.2', true)`);
        const rows = await tx
          .select({
            number: answers.number,
            questionText: answers.questionText,
            topicId: answers.topicId,
            publishedAt: answers.publishedAt,
          })
          .from(answers)
          .where(
            and(
              eq(answers.visibility, 'public'),
              sql`${answers.questionSearch} % search_normalize(${q})`,
              excludeNumber === undefined ? undefined : sql`${answers.number} <> ${excludeNumber}`,
            ),
          )
          .orderBy(
            desc(sql`similarity(${answers.questionSearch}, search_normalize(${q}))`),
            desc(answers.number),
          )
          .limit(Math.min(limit, 10));
        const titles = await topicTitles(
          rows.map((r) => r.topicId),
          tx,
        );
        return rows.map((r) => ({
          number: r.number!,
          questionText: r.questionText,
          topic: r.topicId ? (titles.get(r.topicId) ?? null) : null,
          publishedAt: r.publishedAt!,
        }));
      });
    },

    /** Опубликованные ответы: новые сверху; тема и поиск — по желанию. */
    async publicList(
      opts: { topicId?: string | undefined; query?: string | undefined; page?: number } = {},
    ): Promise<{ items: AnswerCard[]; total: number }> {
      const page = Math.max(1, Math.min(opts.page ?? 1, 1000));
      const words = (opts.query ?? '')
        .replaceAll('\0', ' ') // нулевой символ база не принимает
        .slice(0, 100)
        .split(/\s+/)
        .filter((w) => w.length >= 2)
        .slice(0, 6);
      return db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '3s'`);
        await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.5', true)`);
        const has = (
          column: typeof answers.searchText | typeof answers.questionSearch,
          w: string,
        ) => sql`${column} LIKE '%' || search_normalize(${likeEscape(w)}) || '%'`;
        const find = (match: (w: string) => SQL) =>
          and(
            eq(answers.visibility, 'public'),
            opts.topicId ? eq(answers.topicId, opts.topicId) : undefined,
            ...words.map(match),
          );
        // Сначала — точные слова. Опечатки ищем, только если ничего не нашлось, и
        // только в вопросах: похожесть по длинным текстам ответов росла с их числом
        // и занимала всю базу (ADR 0022).
        let where = find((w) => has(answers.searchText, w));
        let [total] = await tx.select({ n: count() }).from(answers).where(where);
        let rank: SQL | null =
          words.length > 0
            ? sql`(${sql.join(
                words.map(
                  (w) => sql`CASE WHEN ${has(answers.questionSearch, w)} THEN 1 ELSE 0 END`,
                ),
                sql` + `,
              )})`
            : null;
        if (words.length > 0 && !total?.n) {
          where = find(
            (w) =>
              sql`(${has(answers.searchText, w)} OR search_normalize(${w}) <% ${answers.questionSearch})`,
          );
          [total] = await tx.select({ n: count() }).from(answers).where(where);
          rank = sql`(${sql.join(
            words.map(
              (w) => sql`word_similarity(search_normalize(${w}), ${answers.questionSearch})`,
            ),
            sql` + `,
          )})`;
        }
        const rows = await tx
          .select({
            number: answers.number,
            questionText: answers.questionText,
            topicId: answers.topicId,
            publishedAt: answers.publishedAt,
          })
          .from(answers)
          .where(where)
          .orderBy(...(rank ? [desc(rank)] : []), desc(answers.publishedAt), desc(answers.number))
          .limit(PAGE_SIZE)
          .offset((page - 1) * PAGE_SIZE);
        const titles = await topicTitles(
          rows.map((r) => r.topicId),
          tx,
        );
        return {
          total: total?.n ?? 0,
          items: rows.map((r) => ({
            number: r.number!,
            questionText: r.questionText,
            topic: r.topicId ? (titles.get(r.topicId) ?? null) : null,
            publishedAt: r.publishedAt!,
          })),
        };
      });
    },

    /** Ответ по номеру (/q/1024); снятый с публикации — как несуществующий. */
    async publicAnswer(number: number): Promise<PublicAnswer | null> {
      if (!Number.isSafeInteger(number) || number < 1) return null;
      const [row] = await db
        .select({
          number: answers.number,
          questionText: answers.questionText,
          body: answers.body,
          topicId: answers.topicId,
          publishedAt: answers.publishedAt,
        })
        .from(answers)
        .where(and(eq(answers.number, number), eq(answers.visibility, 'public')));
      if (!row) return null;
      const titles = await topicTitles([row.topicId]);
      return {
        number: row.number!,
        questionText: row.questionText,
        body: row.body,
        topicId: row.topicId,
        topic: row.topicId ? (titles.get(row.topicId) ?? null) : null,
        publishedAt: row.publishedAt!,
      };
    },

    /** Опубликованные ответы для карты сайта; раздел выключен — ничего. */
    async sitemap(): Promise<Array<{ number: number; updatedAt: Date }>> {
      if (!(await moduleOn())) return [];
      const rows = await db
        .select({ number: answers.number, updatedAt: answers.updatedAt })
        .from(answers)
        .where(eq(answers.visibility, 'public'))
        .orderBy(desc(answers.number))
        .limit(50_000);
      // день, а не миллисекунда: точное время правки ответа легко сопоставить
      // со временем письма автору
      return rows.map((r) => ({
        number: r.number!,
        updatedAt: new Date(r.updatedAt.toISOString().slice(0, 10)),
      }));
    },

    /** Темы для фильтра и для формы ответа, по порядку. */
    async topics(locale?: Locale): Promise<Topic[]> {
      const main = await mainLocale(db);
      const rows = await db
        .select({ id: questionTopics.id, title: questionTopics.title })
        .from(questionTopics)
        .orderBy(asc(questionTopics.position), asc(questionTopics.createdAt));
      return rows.map((r) => ({ id: r.id, title: pickText(r.title, locale ?? main, main) }));
    },

    // ── кабинет ──────────────────────────────────────────────────────────────

    /** Входящие (question.moderate): только текст вопроса, без автора. */
    async inbox(
      actor: QuestionActor,
      /** query — слова из вопроса или ответа либо номер ответа («12», «№ 12»). */
      opts: { status: InboxStatus; page?: number; query?: string | undefined },
    ): Promise<
      | { ok: true; items: InboxItem[]; total: number; counts: Record<InboxStatus, number> }
      | Fail<'forbidden'>
    > {
      if (!allowed(actor, 'question.moderate')) return { ok: false, error: 'forbidden' };
      const page = Math.max(1, Math.min(opts.page ?? 1, 1000));
      const grouped = await db
        .select({ status: questions.status, n: count() })
        .from(questions)
        .where(settled())
        .groupBy(questions.status);
      const counts: Record<InboxStatus, number> = { new: 0, answered: 0, rejected: 0 };
      for (const g of grouped) counts[g.status] = g.n;
      const query = (opts.query ?? '').replaceAll('\0', ' ').slice(0, 100).trim();
      const words = query
        .split(/\s+/)
        .filter((w) => /[\p{L}\p{N}]/u.test(w))
        .slice(0, 6);
      const number = /^№?\s*(\d{1,9})$/.exec(query)?.[1];
      const matches = query
        ? or(
            number ? eq(answers.number, Number(number)) : undefined,
            words.length > 0
              ? and(
                  ...words.map((w) => {
                    const like = sql`'%' || search_normalize(${likeEscape(w)}) || '%'`;
                    return sql`(search_normalize(${questions.body}) LIKE ${like} OR coalesce(${answers.searchText}, '') LIKE ${like})`;
                  }),
                )
              : sql`false`,
          )
        : undefined;
      const where = and(eq(questions.status, opts.status), settled(), matches);
      const [found] = query
        ? await db
            .select({ n: count() })
            .from(questions)
            .leftJoin(answers, eq(answers.id, questions.answerId))
            .where(where)
        : [{ n: counts[opts.status] }];
      const rows = await db
        .select({
          id: questions.id,
          body: questions.body,
          askedAt: questions.createdAt,
          status: questions.status,
          answerId: answers.id,
          number: answers.number,
          visibility: answers.visibility,
        })
        .from(questions)
        .leftJoin(answers, eq(answers.id, questions.answerId))
        .where(where)
        // новые — сначала старые (ждут дольше); остальные — свежие сверху
        .orderBy(
          opts.status === 'new' ? asc(questions.createdAt) : desc(questions.createdAt),
          asc(questions.id),
        )
        .limit(PAGE_SIZE)
        .offset((page - 1) * PAGE_SIZE);
      return {
        ok: true,
        total: found?.n ?? 0,
        counts,
        items: rows.map((r) => ({
          id: r.id,
          body: r.body,
          askedAt: r.askedAt,
          status: r.status,
          answer:
            r.answerId && r.visibility
              ? { id: r.answerId, number: r.number, visibility: r.visibility }
              : null,
        })),
      };
    },

    /** Один вопрос для экрана ответа (question.moderate), с ответом, если он есть. */
    async question(
      actor: QuestionActor,
      id: string,
    ): Promise<
      { ok: true; question: InboxItem; answer: TeamAnswer | null } | Fail<'forbidden' | 'not_found'>
    > {
      if (!allowed(actor, 'question.moderate')) return { ok: false, error: 'forbidden' };
      const [row] = await db
        .select({
          id: questions.id,
          body: questions.body,
          askedAt: questions.createdAt,
          status: questions.status,
          answerId: questions.answerId,
        })
        .from(questions)
        .where(and(eq(questions.id, id), settled()));
      if (!row) return { ok: false, error: 'not_found' };
      const answer = row.answerId ? await teamAnswer(row.answerId) : null;
      return {
        ok: true,
        question: {
          id: row.id,
          body: row.body,
          askedAt: row.askedAt,
          status: row.status,
          answer: answer
            ? { id: answer.id, number: answer.number, visibility: answer.visibility }
            : null,
        },
        answer,
      };
    },

    /** Отклонить новый вопрос или вернуть отклонённый (question.moderate). */
    async setStatus(
      actor: QuestionActor,
      id: string,
      status: 'new' | 'rejected',
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'changed'>> {
      if (!allowed(actor, 'question.moderate')) return { ok: false, error: 'forbidden' };
      const from = status === 'rejected' ? 'new' : 'rejected';
      return db.transaction(async (tx) => {
        const done = await tx
          .update(questions)
          .set({ status })
          .where(and(eq(questions.id, id), eq(questions.status, from), settled()))
          .returning({ id: questions.id });
        if (done.length === 0) {
          const [exists] = await tx
            .select({ id: questions.id })
            .from(questions)
            .where(and(eq(questions.id, id), settled()));
          return { ok: false, error: exists ? 'changed' : 'not_found' };
        }
        await audit(tx, {
          actorId: actor.userId,
          action: status === 'rejected' ? 'question.reject' : 'question.restore',
          entity: 'question',
          entityId: id,
        });
        return { ok: true };
      });
    },

    /** Ответить на вопрос (question.answer): публично — с номером, или лично автору. */
    async answer(
      actor: QuestionActor,
      questionId: string,
      draft: AnswerDraft,
    ): Promise<
      | { ok: true; answerId: string; number: number | null }
      | Fail<
          | 'forbidden'
          | 'not_found'
          | 'changed'
          | 'already_saved'
          | 'bad_answer'
          | 'bad_question_text'
          | 'bad_topic'
        >
    > {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      const clean = cleanAnswer({ body: draft.body, questionText: draft.questionText });
      if (typeof clean === 'string') return { ok: false, error: clean };
      if (!(await topicExists(draft.topicId))) return { ok: false, error: 'bad_topic' };
      return db.transaction(async (tx) => {
        const [q] = await tx
          .select({
            body: questions.body,
            status: questions.status,
            answerId: questions.answerId,
          })
          .from(questions)
          .where(and(eq(questions.id, questionId), settled()))
          .for('update');
        if (!q) return { ok: false, error: 'not_found' } as const;
        // личный ответ видит только автор: вопрос — его собственный текст
        const questionText =
          draft.visibility === 'public' ? (clean.questionText ?? q.body) : q.body;
        if (q.status !== 'new') {
          // повтор после обрыва связи: этот же человек уже дал ровно этот ответ
          const [mine] = q.answerId
            ? await tx
                .select()
                .from(answers)
                .where(and(eq(answers.id, q.answerId), eq(answers.verifiedBy, actor.userId)))
            : [];
          if (!mine) return { ok: false, error: 'changed' } as const;
          return mine.visibility === draft.visibility &&
            mine.questionText === questionText &&
            mine.body === clean.body &&
            mine.topicId === (draft.topicId ?? null)
            ? ({ ok: true, answerId: mine.id, number: mine.number } as const)
            : ({ ok: false, error: 'already_saved' } as const);
        }
        const [created] = await tx
          .insert(answers)
          .values({
            visibility: draft.visibility,
            questionText,
            body: clean.body!,
            topicId: draft.topicId ?? null,
            verifiedBy: actor.userId,
            verifiedAt: sql`clock_timestamp()`,
          })
          .returning({ id: answers.id, number: answers.number });
        await tx
          .update(questions)
          .set({ status: 'answered', answerId: created!.id })
          .where(eq(questions.id, questionId));
        await queueNotice(tx, questionId);
        await audit(tx, {
          actorId: actor.userId,
          action: 'answer.create',
          entity: 'answer',
          entityId: created!.id,
          after: { questionId, visibility: draft.visibility, number: created!.number },
        });
        return { ok: true, answerId: created!.id, number: created!.number } as const;
      });
    },

    /** Вопрос уже разобран в опубликованном ответе № number (question.answer). */
    async link(
      actor: QuestionActor,
      questionId: string,
      number: number,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'changed' | 'answer_not_found'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      return db.transaction(async (tx) => {
        const [target] = await tx
          .select({ id: answers.id })
          .from(answers)
          .where(and(eq(answers.number, number), eq(answers.visibility, 'public')));
        if (!target) return { ok: false, error: 'answer_not_found' } as const;
        const done = await tx
          .update(questions)
          .set({ status: 'answered', answerId: target.id })
          .where(and(eq(questions.id, questionId), eq(questions.status, 'new'), settled()))
          .returning({ id: questions.id });
        if (done.length === 0) {
          const [exists] = await tx
            .select({ id: questions.id })
            .from(questions)
            .where(and(eq(questions.id, questionId), settled()));
          return { ok: false, error: exists ? 'changed' : 'not_found' } as const;
        }
        await queueNotice(tx, questionId);
        await audit(tx, {
          actorId: actor.userId,
          action: 'question.link',
          entity: 'question',
          entityId: questionId,
          after: { number },
        });
        return { ok: true } as const;
      });
    },

    /**
     * Отвязать вопрос от ответа, если ошиблись (question.answer). Только от ответа
     * с номером: личный ответ правят, а не отвязывают — иначе он останется ничьим.
     */
    async unlink(
      actor: QuestionActor,
      questionId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'changed' | 'private_answer'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: questions.status, number: answers.number })
          .from(questions)
          .leftJoin(answers, eq(answers.id, questions.answerId))
          .where(and(eq(questions.id, questionId), settled()))
          .for('update', { of: questions });
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (row.status !== 'answered') return { ok: false, error: 'changed' } as const;
        if (row.number === null) return { ok: false, error: 'private_answer' } as const;
        await tx
          .update(questions)
          .set({ status: 'new', answerId: null })
          .where(eq(questions.id, questionId));
        // письмо ещё не ушло — и не уйдёт: вопрос снова ждёт ответа
        await tx
          .delete(questionNotifications)
          .where(eq(questionNotifications.questionId, questionId));
        await audit(tx, {
          actorId: actor.userId,
          action: 'question.unlink',
          entity: 'question',
          entityId: questionId,
          before: { number: row.number },
        });
        return { ok: true } as const;
      });
    },

    /** Ответ целиком для правки (question.answer). */
    async getAnswer(
      actor: QuestionActor,
      answerId: string,
    ): Promise<{ ok: true; answer: TeamAnswer } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      const answer = await teamAnswer(answerId);
      return answer ? { ok: true, answer } : { ok: false, error: 'not_found' };
    },

    /**
     * Изменить ответ (question.answer): текст, вопрос для читателей, тему,
     * видимость. Снятый с публикации ответ сохраняет номер; личный при
     * публикации получает номер. seen — версия (TeamAnswer.version), с которой
     * открыли форму: чужую правку не затираем.
     */
    async updateAnswer(
      actor: QuestionActor,
      answerId: string,
      patch: AnswerPatch,
      opts: { seen?: Date | undefined } = {},
    ): Promise<
      | { ok: true; number: number | null }
      | Fail<
          'forbidden' | 'not_found' | 'changed' | 'bad_answer' | 'bad_question_text' | 'bad_topic'
        >
    > {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      const clean = cleanAnswer(patch);
      if (typeof clean === 'string') return { ok: false, error: clean };
      if (!(await topicExists(patch.topicId))) return { ok: false, error: 'bad_topic' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            visibility: answers.visibility,
            number: answers.number,
            topicId: answers.topicId,
            questionText: answers.questionText,
            body: answers.body,
            verifiedAt: answers.verifiedAt,
          })
          .from(answers)
          .where(eq(answers.id, answerId))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (opts.seen && row.verifiedAt.getTime() !== opts.seen.getTime()) {
          // тот же текст — не конфликт: так выглядит и повтор после обрыва связи
          const kept = <T>(next: T | undefined, now: T) => next === undefined || next === now;
          return kept(patch.visibility, row.visibility) &&
            kept(clean.body, row.body) &&
            kept(clean.questionText, row.questionText) &&
            kept(patch.topicId, row.topicId)
            ? ({ ok: true, number: row.number } as const)
            : ({ ok: false, error: 'changed' } as const);
        }
        // в журнал — без текстов: вопрос слушателя туда не попадает
        const before = { visibility: row.visibility, number: row.number, topicId: row.topicId };
        const [after] = await tx
          .update(answers)
          .set({
            ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
            ...(clean.body !== undefined ? { body: clean.body } : {}),
            ...(clean.questionText !== undefined ? { questionText: clean.questionText } : {}),
            ...(patch.topicId !== undefined ? { topicId: patch.topicId } : {}),
            // время базы: каждое сохранение — новое подтверждение (правило триггера)
            verifiedBy: actor.userId,
            verifiedAt: sql`clock_timestamp()`,
          })
          .where(eq(answers.id, answerId))
          .returning({
            visibility: answers.visibility,
            number: answers.number,
            topicId: answers.topicId,
          });
        await audit(tx, {
          actorId: actor.userId,
          action: 'answer.update',
          entity: 'answer',
          entityId: answerId,
          before,
          after,
        });
        return { ok: true, number: after!.number } as const;
      });
    },

    async createTopic(
      actor: QuestionActor,
      title: string,
    ): Promise<{ ok: true; id: string } | Fail<'forbidden' | 'bad_title' | 'topic_exists'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      const clean = cleanMultiline(title).replace(/\s+/g, ' ');
      if (clean === '' || textLength(clean) > 60) return { ok: false, error: 'bad_title' };
      const main = await mainLocale(db);
      return db.transaction(async (tx) => {
        if (await topicTaken(tx, main, clean)) return { ok: false, error: 'topic_exists' } as const;
        const [last] = await tx
          .select({ position: sql<number>`coalesce(max(${questionTopics.position}), -1)` })
          .from(questionTopics);
        const [row] = await tx
          .insert(questionTopics)
          .values({
            title: { [main]: clean } as LocalizedText,
            position: (last?.position ?? -1) + 1,
          })
          .returning({ id: questionTopics.id });
        await audit(tx, {
          actorId: actor.userId,
          action: 'question_topic.create',
          entity: 'question_topic',
          entityId: row!.id,
        });
        return { ok: true, id: row!.id } as const;
      });
    },

    async renameTopic(
      actor: QuestionActor,
      id: string,
      title: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'bad_title' | 'not_found' | 'topic_exists'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      const clean = cleanMultiline(title).replace(/\s+/g, ' ');
      if (clean === '' || textLength(clean) > 60) return { ok: false, error: 'bad_title' };
      const main = await mainLocale(db);
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ title: questionTopics.title })
          .from(questionTopics)
          .where(eq(questionTopics.id, id))
          .for('update');
        if (!row) return { ok: false, error: 'not_found' } as const;
        if (await topicTaken(tx, main, clean, id)) {
          return { ok: false, error: 'topic_exists' } as const;
        }
        await tx
          .update(questionTopics)
          .set({ title: { ...row.title, [main]: clean } })
          .where(eq(questionTopics.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'question_topic.rename',
          entity: 'question_topic',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },

    /** Удалить тему: ответы остаются, просто без темы. */
    async deleteTopic(
      actor: QuestionActor,
      id: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'question.answer')) return { ok: false, error: 'forbidden' };
      return db.transaction(async (tx) => {
        const gone = await tx
          .delete(questionTopics)
          .where(eq(questionTopics.id, id))
          .returning({ id: questionTopics.id });
        if (gone.length === 0) return { ok: false, error: 'not_found' } as const;
        await audit(tx, {
          actorId: actor.userId,
          action: 'question_topic.delete',
          entity: 'question_topic',
          entityId: id,
        });
        return { ok: true } as const;
      });
    },

    /** Открыть приём или закрыть его — насовсем или до даты (question.moderate). */
    async setIntake(
      actor: QuestionActor,
      value: { open: boolean; until: string | null },
    ): Promise<{ ok: true } | Fail<'forbidden' | 'bad_date'>> {
      if (!allowed(actor, 'question.moderate')) return { ok: false, error: 'forbidden' };
      const until = value.open ? null : value.until;
      if (until !== null) {
        const [zoneRow] = await db
          .select()
          .from(siteSettings)
          .where(eq(siteSettings.key, 'site.time_zone'));
        const zone = parseSiteSettings(zoneRow ? [zoneRow] : [])['site.time_zone'];
        // дата — завтра или позже, не дальше чем через год
        const today = dateIn(zone, now());
        const limit = dateIn(zone, new Date(now().getTime() + 366 * 86_400_000));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until <= today || until > limit) {
          return { ok: false, error: 'bad_date' };
        }
      }
      const next = { open: value.open, until };
      await db.transaction(async (tx) => {
        await tx
          .insert(siteSettings)
          .values({ key: 'questions.intake', value: next })
          .onConflictDoUpdate({ target: siteSettings.key, set: { value: next } });
        await audit(tx, {
          actorId: actor.userId,
          action: 'questions.intake',
          entity: 'site_settings',
          entityId: 'questions.intake',
          after: next,
        });
      });
      return { ok: true };
    },

    /** Сколько новых вопросов ждут ответа (для кабинета; question.moderate). */
    async waitingCount(actor: QuestionActor): Promise<number> {
      if (!allowed(actor, 'question.moderate')) return 0;
      const [row] = await db
        .select({ n: count() })
        .from(questions)
        .where(and(eq(questions.status, 'new'), settled()));
      return row?.n ?? 0;
    },
  });

  async function teamAnswer(answerId: string): Promise<TeamAnswer | null> {
    const [row] = await db
      .select({
        id: answers.id,
        number: answers.number,
        visibility: answers.visibility,
        questionText: answers.questionText,
        body: answers.body,
        topicId: answers.topicId,
        version: answers.verifiedAt,
      })
      .from(answers)
      .where(eq(answers.id, answerId));
    if (!row) return null;
    const [linked] = await db
      .select({ n: count() })
      .from(questions)
      .where(eq(questions.answerId, answerId));
    return { ...row, questions: linked?.n ?? 0 };
  }
}

export type Questions = ReturnType<typeof createQuestions>;
