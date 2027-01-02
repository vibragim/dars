import { and, asc, desc, eq, inArray, sql, TransactionRollbackError } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import { can, cleanLine, cleanMultiline, textLength, type Permission, type Role } from '@it/shared';
import { QUIZ_LIMITS } from '@/lib/poll-limits';
import { share } from '@/lib/poll-view';
import { reviewDue, reviewPlan, type ReviewPlan } from '@/lib/review';
import { hasVerifiedEmail } from './accounts';
import { audit } from './audit';
import { effectiveRole } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { uuidOf } from './ids';
import { moduleOn } from './modules';
import { pgCode } from './pg-error';
import {
  placeColumns,
  placeExists,
  placeKey,
  placeOf,
  publicPlaces,
  samePlace,
  teamPlaces,
  type Place,
  type PlaceRef,
  type TeamPlace,
} from './places';
import { createLimiter } from './rate-limit';
import { withCleanErrors } from './service-failure';
import { firstRepeat, lowerKeys } from './text-keys';

const { quizzes, quizQuestions, quizOptions, quizAttempts, quizAttemptAnswers, siteSettings } =
  schema;

/**
 * Тесты знаний с автопроверкой (ADR 0019).
 *
 * Проходят вошедшие с подтверждённой почтой (ТЗ, раздел 5). Верные ответы и
 * пояснения уходят из сервиса только в итогах сданной попытки: проверяет
 * сервер, база ещё раз считает верность каждого ответа и сверяет счёт
 * (миграция 0013). Повторение через 1, 7 и 30 дней считается по попыткам
 * (lib/review.ts).
 *
 * Права по матрице: quiz.create — teacher, editor, assistant (черновики);
 * quiz.publish — только teacher: публикация, снятие и правка опубликованного.
 * Команда видит только общие числа, без результатов отдельных людей.
 */

export { QUIZ_LIMITS };

/** Попыток от одного человека за окно (все тесты вместе). */
export const QUIZ_SUBMIT_LIMIT = { max: 10, windowMs: 10 * 60_000 } as const;

export const TEAM_PAGE_SIZE = 20;

export type QuizActor = { userId: string; role: Role };

/** Кто действует: член команды без пройденного TOTP — с правами слушателя. */
export const quizActor = (user: SessionUser): QuizActor => ({
  userId: user.userId,
  role: effectiveRole(user),
});

/**
 * Вопрос из формы. id вопроса и вариантов присылает форма правки
 * опубликованного теста: тексты пишутся по ним, а не по порядку.
 */
export type QuizQuestionInput = {
  id?: string | undefined;
  text: string;
  explanation: string | null;
  options: ReadonlyArray<{ id?: string | undefined; text: string; correct: boolean }>;
};

export type QuizInput = {
  title: string;
  intro: string | null;
  questions: readonly QuizQuestionInput[];
  place: PlaceRef | null;
};

/** Что поправили в опубликованном тесте: для журнала. */
type Correction = {
  title?: string;
  intro?: string | null;
  questions: Array<{ id: string; text: string; explanation: string | null }>;
  options: Array<{ id: string; text: string; correct: boolean }>;
};

export type QuizInvalid = {
  ok: false;
  error: 'invalid';
  field:
    'title' | 'intro' | 'questions' | 'question' | 'explanation' | 'options' | 'option' | 'place';
  /** Номер вопроса (с нуля), если ошибка в нём. */
  question?: number;
  /** Номер варианта (с нуля). */
  option?: number;
  reason: 'empty' | 'too_long' | 'too_few' | 'too_many' | 'duplicate' | 'no_correct' | 'not_found';
};

type Fail<E extends string> = { ok: false; error: E };
/** Первая отправка формы дошла, а потом в ней что-то поменяли: тест id уже есть. */
type AlreadySaved = {
  ok: false;
  error: 'already_saved';
  id: string;
  /** Сохранённое уже опубликовано. */
  published: boolean;
  /** Текст тот же, отличается только «черновик или опубликовать». */
  same: boolean;
};

export type QuizMine = {
  attempts: number;
  best: { score: number; total: number };
  last: { score: number; total: number; at: Date };
  review: ReviewPlan;
  /** Пора повторить. */
  due: boolean;
};

export type QuizCard = {
  id: string;
  title: string;
  intro: string | null;
  questionCount: number;
  publishedAt: Date;
  /** Урок или плейлист теста, если слушатель его видит. */
  place: Place | null;
  /** Попытки этого человека; null — не проходил (или гость). */
  mine: QuizMine | null;
};

export type QuizToTake = QuizCard & {
  /** ok — можно сдать; иначе что сделать сначала. */
  canTake: 'ok' | 'sign_in' | 'verify_email';
  /** Без верных ответов и пояснений; multiple — верных несколько. */
  questions: Array<{
    id: string;
    text: string;
    multiple: boolean;
    options: Array<{ id: string; text: string }>;
  }>;
};

export type QuizAnswer = { questionId: string; optionIds: readonly string[] };

export type QuizResult = {
  score: number;
  total: number;
  questions: Array<{
    id: string;
    text: string;
    explanation: string | null;
    options: Array<{ id: string; text: string }>;
    chosen: string[];
    correctIds: string[];
    right: boolean;
  }>;
  review: ReviewPlan;
};

export type SubmitResult =
  | { ok: true; result: QuizResult }
  | Fail<'forbidden' | 'module_off' | 'verify_email' | 'not_found' | 'incomplete' | 'bad_answer'>
  | { ok: false; error: 'too_many'; retryAfterSec: number };

export type TeamQuizRow = {
  id: string;
  title: string;
  status: 'draft' | 'published';
  questionCount: number;
  attempts: number;
  publishedAt: Date | null;
  createdAt: Date;
};

export type TeamQuiz = {
  id: string;
  title: string;
  intro: string | null;
  status: 'draft' | 'published';
  /** Версия (время последней правки): публикуют ту, что видели (ADR 0019). */
  version: string;
  publishedAt: Date | null;
  createdAt: Date;
  place: TeamPlace | null;
  questions: Array<{
    id: string;
    text: string;
    explanation: string | null;
    options: Array<{ id: string; text: string; correct: boolean }>;
    /** Сколько процентов попыток ответили верно (целые); null — попыток нет. */
    rightPct: number | null;
  }>;
  /** averagePct — процент верных ответов во всех попытках (целые); null — попыток нет. */
  stats: { attempts: number; people: number; averagePct: number | null };
};

type Deps = { db: Database; now?: () => Date };
type Reader = Pick<Database, 'select' | 'execute'>;

type Clean = {
  title: string;
  intro: string | null;
  questions: Array<{
    text: string;
    explanation: string | null;
    options: Array<{ text: string; correct: boolean }>;
  }>;
};

/** Вопросы с вариантами (и верными ответами) — только для сервера и кабинета. */
async function structureOf(db: Reader, quizId: string) {
  const rows = await db
    .select({
      questionId: quizQuestions.id,
      text: quizQuestions.text,
      explanation: quizQuestions.explanation,
      optionId: quizOptions.id,
      optionText: quizOptions.text,
      correct: quizOptions.correct,
    })
    .from(quizQuestions)
    .innerJoin(quizOptions, eq(quizOptions.questionId, quizQuestions.id))
    .where(eq(quizQuestions.quizId, quizId))
    .orderBy(asc(quizQuestions.position), asc(quizOptions.position));
  const questions: Array<{
    id: string;
    text: string;
    explanation: string | null;
    options: Array<{ id: string; text: string; correct: boolean }>;
  }> = [];
  for (const r of rows) {
    let q = questions.at(-1);
    if (q?.id !== r.questionId) {
      q = { id: r.questionId, text: r.text, explanation: r.explanation, options: [] };
      questions.push(q);
    }
    q.options.push({ id: r.optionId, text: r.optionText, correct: r.correct });
  }
  return questions;
}

/** Тест уже ровно такой: сверить повтор запроса и чужую правку (id вопросов не в счёт). */
function sameContent(
  row: {
    title: string;
    intro: string | null;
    contentItemId: string | null;
    collectionId: string | null;
  },
  current: Awaited<ReturnType<typeof structureOf>>,
  fields: {
    title: string;
    intro: string | null;
    questions: ReadonlyArray<{
      text: string;
      explanation: string | null;
      options: ReadonlyArray<{ text: string; correct: boolean }>;
    }>;
  },
  place: PlaceRef | null,
): boolean {
  const was = placeOf(row);
  const shape = (questions: typeof fields.questions) =>
    JSON.stringify(
      questions.map((q) => [q.text, q.explanation, q.options.map((o) => [o.text, o.correct])]),
    );
  return (
    row.title === fields.title &&
    row.intro === fields.intro &&
    (samePlace(was, place) || (was === null && place === null)) &&
    shape(current) === shape(fields.questions)
  );
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/**
 * Число вопросов теста. Внешний столбец — с именем таблицы: в запросе к одной
 * таблице Drizzle пишет `${quizzes.id}` голым "id", и в подзапросе оно указало бы
 * на quiz_questions.id (счёт всегда 0).
 */
const QUESTION_COUNT = sql<number>`(SELECT count(*)::int FROM ${quizQuestions} qq WHERE qq.quiz_id = ${quizzes}.id)`;

/** Строка списка в кабинете. */
const TEAM_ROW = {
  id: quizzes.id,
  title: quizzes.title,
  status: quizzes.status,
  attempts: quizzes.attempts,
  publishedAt: quizzes.publishedAt,
  createdAt: quizzes.createdAt,
  questionCount: QUESTION_COUNT,
};
/** Черновики сверху, потом опубликованные, новые первыми. */
const TEAM_ORDER = [
  sql`CASE WHEN ${quizzes.status} = 'draft' THEN 0 ELSE 1 END`,
  desc(sql`coalesce(${quizzes.publishedAt}, ${quizzes.createdAt})`),
  desc(quizzes.id),
] as const;

export function createQuizzes(deps: Deps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createLimiter(QUIZ_SUBMIT_LIMIT.max, QUIZ_SUBMIT_LIMIT.windowMs, () =>
    now().getTime(),
  );
  const allowed = (actor: QuizActor | null, permission: Permission) =>
    actor !== null && can(actor.role, permission);

  async function timeZone(): Promise<string> {
    const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, 'site.time_zone'));
    return parseSiteSettings(rows)['site.time_zone'];
  }

  /**
   * Поля теста: очистить тексты и проверить пределы. current — место, к которому
   * тест уже привязан: его можно оставить, даже если урок в корзине.
   */
  async function clean(
    reader: Reader,
    input: QuizInput,
    current: PlaceRef | null,
  ): Promise<({ ok: true } & Clean) | QuizInvalid> {
    const bad = (
      field: QuizInvalid['field'],
      reason: QuizInvalid['reason'],
      at: { question?: number; option?: number } = {},
    ): QuizInvalid => ({ ok: false, error: 'invalid', field, ...at, reason });
    const title = cleanLine(input.title);
    if (title === '') return bad('title', 'empty');
    if (textLength(title) > QUIZ_LIMITS.title) return bad('title', 'too_long');
    const intro = cleanMultiline(input.intro ?? '') || null;
    if (intro && textLength(intro) > QUIZ_LIMITS.intro) return bad('intro', 'too_long');
    if (input.questions.length === 0) return bad('questions', 'too_few');
    if (input.questions.length > QUIZ_LIMITS.questions) return bad('questions', 'too_many');
    const questions: Clean['questions'] = [];
    for (const [question, q] of input.questions.entries()) {
      const text = cleanMultiline(q.text);
      if (text === '') return bad('question', 'empty', { question });
      if (textLength(text) > QUIZ_LIMITS.question) return bad('question', 'too_long', { question });
      const explanation = cleanMultiline(q.explanation ?? '') || null;
      if (explanation && textLength(explanation) > QUIZ_LIMITS.explanation) {
        return bad('explanation', 'too_long', { question });
      }
      if (q.options.length < QUIZ_LIMITS.minOptions) return bad('options', 'too_few', { question });
      if (q.options.length > QUIZ_LIMITS.maxOptions)
        return bad('options', 'too_many', { question });
      const options = q.options.map((o) => ({ text: cleanLine(o.text), correct: o.correct }));
      for (const [option, o] of options.entries()) {
        if (o.text === '') return bad('option', 'empty', { question, option });
        if (textLength(o.text) > QUIZ_LIMITS.option) {
          return bad('option', 'too_long', { question, option });
        }
      }
      if (!options.some((o) => o.correct)) return bad('options', 'no_correct', { question });
      questions.push({ text, explanation, options });
    }
    // совпадение вариантов — как у уникального индекса в базе (lower), одним запросом
    const keys = await lowerKeys(
      reader,
      questions.flatMap((q) => q.options.map((o) => o.text)),
    );
    let from = 0;
    for (const [question, q] of questions.entries()) {
      const twin = firstRepeat(keys.slice(from, from + q.options.length));
      if (twin >= 0) return bad('options', 'duplicate', { question, option: twin });
      from += q.options.length;
    }
    if (
      input.place &&
      !samePlace(input.place, current) &&
      !(await placeExists(reader, input.place))
    ) {
      return bad('place', 'not_found');
    }
    return { ok: true, title, intro, questions };
  }

  async function writeQuestions(
    tx: Pick<Database, 'insert'>,
    quizId: string,
    questions: Clean['questions'],
  ) {
    const rows = await tx
      .insert(quizQuestions)
      .values(
        questions.map((q, position) => ({
          quizId,
          position,
          text: q.text,
          explanation: q.explanation,
        })),
      )
      .returning({ id: quizQuestions.id, position: quizQuestions.position });
    const idAt = new Map(rows.map((r) => [r.position, r.id]));
    await tx.insert(quizOptions).values(
      questions.flatMap((q, i) =>
        q.options.map((o, position) => ({
          questionId: idAt.get(i)!,
          position,
          text: o.text,
          correct: o.correct,
        })),
      ),
    );
  }

  /** Попытки человека по тестам: время, счёт, план повторения по поясу сайта. */
  async function attemptsOf(userId: string, quizIds: readonly string[]) {
    if (quizIds.length === 0) return new Map<string, QuizMine>();
    const zone = await timeZone();
    const rows = await db
      .select({
        quizId: quizAttempts.quizId,
        score: quizAttempts.score,
        total: quizAttempts.total,
        at: quizAttempts.createdAt,
      })
      .from(quizAttempts)
      .where(and(eq(quizAttempts.userId, userId), inArray(quizAttempts.quizId, [...quizIds])))
      .orderBy(asc(quizAttempts.createdAt));
    const byQuiz = new Map<string, typeof rows>();
    for (const r of rows) byQuiz.set(r.quizId, [...(byQuiz.get(r.quizId) ?? []), r]);
    const out = new Map<string, QuizMine>();
    for (const [quizId, list] of byQuiz) {
      const last = list.at(-1)!;
      const best = list.reduce((a, b) => (b.score / b.total > a.score / a.total ? b : a));
      const review = reviewPlan(
        list.map((r) => r.at),
        zone,
      );
      out.set(quizId, {
        attempts: list.length,
        best: { score: best.score, total: best.total },
        last: { score: last.score, total: last.total, at: last.at },
        review,
        due: reviewDue(review, now()),
      });
    }
    return out;
  }

  /** Карточки опубликованных тестов в порядке ids. */
  async function cards(actor: QuizActor | null, ids: readonly string[]): Promise<QuizCard[]> {
    const unique = [...new Set(ids.flatMap((id) => uuidOf(id) ?? []))];
    if (unique.length === 0 || !(await moduleOn(db, 'quizzes'))) return [];
    const rows = await db
      .select({
        id: quizzes.id,
        title: quizzes.title,
        intro: quizzes.intro,
        publishedAt: quizzes.publishedAt,
        contentItemId: quizzes.contentItemId,
        collectionId: quizzes.collectionId,
        questionCount: QUESTION_COUNT,
      })
      .from(quizzes)
      .where(and(inArray(quizzes.id, unique), eq(quizzes.status, 'published')));
    if (rows.length === 0) return [];
    const [places, mine] = await Promise.all([
      publicPlaces(
        db,
        rows.flatMap((r) => placeOf(r) ?? []),
      ),
      actor
        ? attemptsOf(
            actor.userId,
            rows.map((r) => r.id),
          )
        : new Map<string, QuizMine>(),
    ]);
    const byId = new Map(
      rows.map((r) => {
        const ref = placeOf(r);
        const card: QuizCard = {
          id: r.id,
          title: r.title,
          intro: r.intro,
          questionCount: Number(r.questionCount),
          publishedAt: r.publishedAt!,
          place: ref ? (places.get(placeKey(ref)) ?? null) : null,
          mine: mine.get(r.id) ?? null,
        };
        return [r.id, card];
      }),
    );
    return unique.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * Опубликовать внутри транзакции. seen — версия, которую видел преподаватель:
   * черновик успели изменить — не публикуем (changed).
   */
  async function publishIn(
    tx: Pick<Database, 'update' | 'select'>,
    actor: QuizActor,
    id: string,
    seen?: Date,
  ): Promise<{ ok: true; done: boolean } | Fail<'not_found' | 'changed'>> {
    const [row] = await tx
      .select({ status: quizzes.status, updatedAt: quizzes.updatedAt })
      .from(quizzes)
      .where(eq(quizzes.id, id))
      .for('update');
    if (!row) return { ok: false, error: 'not_found' };
    if (row.status === 'published') return { ok: true, done: false };
    if (seen && row.updatedAt.getTime() !== seen.getTime()) return { ok: false, error: 'changed' };
    await tx
      .update(quizzes)
      .set({ status: 'published', publishedBy: actor.userId })
      .where(eq(quizzes.id, id));
    return { ok: true, done: true };
  }

  async function publishedIds(where: ReturnType<typeof and>, limit = 50) {
    const rows = await db
      .select({ id: quizzes.id })
      .from(quizzes)
      .where(and(eq(quizzes.status, 'published'), where))
      .orderBy(desc(quizzes.publishedAt), desc(quizzes.id))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  return withCleanErrors('quizzes', {
    moduleOn: () => moduleOn(db, 'quizzes'),

    cards,

    async get(actor: QuizActor | null, id: string): Promise<QuizCard | null> {
      return (await cards(actor, [id]))[0] ?? null;
    },

    /** Опубликованные тесты урока или плейлиста. */
    async attached(actor: QuizActor | null, place: PlaceRef): Promise<QuizCard[]> {
      const placeId = uuidOf(place.id);
      if (!placeId || !(await moduleOn(db, 'quizzes'))) return [];
      const column = place.kind === 'lesson' ? quizzes.contentItemId : quizzes.collectionId;
      return cards(actor, await publishedIds(eq(column, placeId)));
    },

    /** Тест для прохождения: вопросы и варианты без верных ответов и пояснений. */
    async forTaking(actor: QuizActor | null, id: string): Promise<QuizToTake | null> {
      const [card] = await cards(actor, [id]);
      if (!card) return null;
      const structure = await structureOf(db, card.id);
      const canTake: QuizToTake['canTake'] =
        !actor || !allowed(actor, 'quiz.take')
          ? 'sign_in'
          : (await hasVerifiedEmail(db, actor.userId))
            ? 'ok'
            : 'verify_email';
      return {
        ...card,
        canTake,
        // поля перечислены явно: верные ответы и пояснения сюда не попадают
        questions: structure.map((q) => ({
          id: q.id,
          text: q.text,
          multiple: q.options.filter((o) => o.correct).length > 1,
          options: q.options.map((o) => ({ id: o.id, text: o.text })),
        })),
      };
    },

    /** Сдать попытку: проверяет сервер, база сверяет счёт. */
    async submit(
      actor: QuizActor | null,
      rawId: string,
      answers: readonly QuizAnswer[],
    ): Promise<SubmitResult> {
      if (!actor || !allowed(actor, 'quiz.take')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      // пауза — до работы с базой: неверные попытки тоже считаются
      const wait = limiter.take(actor.userId);
      if (wait !== true) return { ok: false, error: 'too_many', retryAfterSec: wait };
      if (!(await moduleOn(db, 'quizzes'))) return { ok: false, error: 'module_off' };
      if (!(await hasVerifiedEmail(db, actor.userId))) return { ok: false, error: 'verify_email' };
      const [quiz] = await db
        .select({ id: quizzes.id })
        .from(quizzes)
        .where(and(eq(quizzes.id, id), eq(quizzes.status, 'published')));
      if (!quiz) return { ok: false, error: 'not_found' };
      const structure = await structureOf(db, quiz.id);

      // разбор ответов: вопрос этого теста, один раз; варианты этого вопроса, без повторов
      const byQuestion = new Map(structure.map((q) => [q.id, q]));
      const chosen = new Map<string, string[]>();
      for (const answer of answers) {
        const q = byQuestion.get(answer.questionId.toLowerCase());
        if (!q || chosen.has(q.id)) return { ok: false, error: 'bad_answer' };
        // пустой ответ — вопрос пропущен
        if (answer.optionIds.length === 0) continue;
        const known = new Set(q.options.map((o) => o.id));
        const picks = [...new Set(answer.optionIds.map((o) => o.toLowerCase()))];
        const multiple = q.options.filter((o) => o.correct).length > 1;
        if (
          picks.length !== answer.optionIds.length ||
          picks.some((o) => !known.has(o)) ||
          (!multiple && picks.length !== 1)
        ) {
          return { ok: false, error: 'bad_answer' };
        }
        chosen.set(q.id, picks);
      }
      if (chosen.size !== structure.length) return { ok: false, error: 'incomplete' };

      const graded = structure.map((q) => {
        const picks = chosen.get(q.id)!;
        const correctIds = q.options.filter((o) => o.correct).map((o) => o.id);
        return { q, picks, correctIds, right: sameSet(picks, correctIds) };
      });
      const score = graded.filter((g) => g.right).length;
      try {
        await db.transaction(async (tx) => {
          const [attempt] = await tx
            .insert(quizAttempts)
            .values({ quizId: quiz.id, userId: actor.userId, score, total: structure.length })
            .returning({ id: quizAttempts.id });
          await tx.insert(quizAttemptAnswers).values(
            graded.map((g) => ({
              attemptId: attempt!.id,
              questionId: g.q.id,
              optionIds: g.picks,
              // база считает верность сама и сверяет счёт при фиксации
              correct: g.right,
            })),
          );
        });
      } catch (error) {
        // тест сняли с публикации, пока человек отвечал (правило базы)
        if (pgCode(error) === '23514') return { ok: false, error: 'not_found' };
        throw error;
      }
      const mine = (await attemptsOf(actor.userId, [quiz.id])).get(quiz.id);
      return {
        ok: true,
        result: {
          score,
          total: structure.length,
          questions: graded.map((g) => ({
            id: g.q.id,
            text: g.q.text,
            explanation: g.q.explanation,
            options: g.q.options.map((o) => ({ id: o.id, text: o.text })),
            chosen: g.picks,
            correctIds: g.correctIds,
            right: g.right,
          })),
          review: mine?.review ?? { done: 1, due: null, dueOn: null },
        },
      };
    },

    /** Тесты, которые человек проходил: сначала те, что пора повторить. */
    async mine(actor: QuizActor | null): Promise<Array<QuizCard & { mine: QuizMine }>> {
      if (!actor || !(await moduleOn(db, 'quizzes'))) return [];
      const taken = await db
        .selectDistinct({ quizId: quizAttempts.quizId })
        .from(quizAttempts)
        .where(eq(quizAttempts.userId, actor.userId));
      const list = (await cards(
        actor,
        taken.map((t) => t.quizId),
      )) as Array<QuizCard & { mine: QuizMine }>;
      return list
        .filter((c) => c.mine !== null)
        .toSorted(
          (a, b) =>
            Number(b.mine.due) - Number(a.mine.due) ||
            b.mine.last.at.getTime() - a.mine.last.at.getTime(),
        );
    },

    // ── кабинет ───────────────────────────────────────────────────────────────

    async teamList(
      actor: QuizActor,
      opts: { page: number },
    ): Promise<{ items: TeamQuizRow[]; more: boolean } | null> {
      if (!allowed(actor, 'quiz.create')) return null;
      const page = Math.max(1, Math.floor(opts.page));
      const rows = await db
        .select(TEAM_ROW)
        .from(quizzes)
        .orderBy(...TEAM_ORDER)
        .limit(TEAM_PAGE_SIZE + 1)
        .offset((page - 1) * TEAM_PAGE_SIZE);
      return {
        items: rows
          .slice(0, TEAM_PAGE_SIZE)
          .map((r) => ({ ...r, questionCount: Number(r.questionCount) })),
        more: rows.length > TEAM_PAGE_SIZE,
      };
    },

    /**
     * Тесты урока или плейлиста в кабинете — и черновики: первые TEAM_PAGE_SIZE
     * и сколько их всего.
     */
    async teamAttached(
      actor: QuizActor,
      place: PlaceRef,
    ): Promise<{ items: TeamQuizRow[]; total: number } | null> {
      if (!allowed(actor, 'quiz.create')) return null;
      const placeId = uuidOf(place.id);
      if (!placeId) return { items: [], total: 0 };
      const column = place.kind === 'lesson' ? quizzes.contentItemId : quizzes.collectionId;
      const [rows, total] = await Promise.all([
        db
          .select(TEAM_ROW)
          .from(quizzes)
          .where(eq(column, placeId))
          .orderBy(...TEAM_ORDER)
          .limit(TEAM_PAGE_SIZE),
        db.$count(quizzes, eq(column, placeId)),
      ]);
      return {
        items: rows.map((r) => ({ ...r, questionCount: Number(r.questionCount) })),
        total,
      };
    },

    async teamGet(actor: QuizActor, rawId: string): Promise<TeamQuiz | null> {
      const id = uuidOf(rawId);
      if (!allowed(actor, 'quiz.create') || !id) return null;
      const [row] = await db
        .select({
          id: quizzes.id,
          title: quizzes.title,
          intro: quizzes.intro,
          status: quizzes.status,
          publishedAt: quizzes.publishedAt,
          createdAt: quizzes.createdAt,
          updatedAt: quizzes.updatedAt,
          contentItemId: quizzes.contentItemId,
          collectionId: quizzes.collectionId,
        })
        .from(quizzes)
        .where(eq(quizzes.id, id));
      if (!row) return null;
      const [structure, totals, shares] = await Promise.all([
        structureOf(db, id),
        db
          .select({
            attempts: sql<number>`count(*)::int`,
            people: sql<number>`count(DISTINCT ${quizAttempts.userId})::int`,
            score: sql<number>`coalesce(sum(${quizAttempts.score}), 0)::int`,
            total: sql<number>`coalesce(sum(${quizAttempts.total}), 0)::int`,
          })
          .from(quizAttempts)
          .where(eq(quizAttempts.quizId, id)),
        db
          .select({
            questionId: quizAttemptAnswers.questionId,
            right: sql<number>`count(*) FILTER (WHERE ${quizAttemptAnswers.correct})::int`,
            all: sql<number>`count(*)::int`,
          })
          .from(quizAttemptAnswers)
          .innerJoin(quizQuestions, eq(quizQuestions.id, quizAttemptAnswers.questionId))
          .where(eq(quizQuestions.quizId, id))
          .groupBy(quizAttemptAnswers.questionId),
      ]);
      const ref = placeOf(row);
      const place = ref
        ? ((await teamPlaces(db, [ref], { withTrash: true })).get(placeKey(ref)) ?? null)
        : null;
      // проценты — из целых чисел: доля в дробях округлилась бы с ошибкой (29/200 → 14)
      const rightBy = new Map(
        shares.map((s) => [s.questionId, share(Number(s.right), Number(s.all))]),
      );
      const t = totals[0]!;
      return {
        id: row.id,
        title: row.title,
        intro: row.intro,
        status: row.status,
        version: row.updatedAt.toISOString(),
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        place,
        questions: structure.map((q) => ({ ...q, rightPct: rightBy.get(q.id) ?? null })),
        stats: {
          attempts: Number(t.attempts),
          people: Number(t.people),
          averagePct: Number(t.total) > 0 ? share(Number(t.score), Number(t.total)) : null,
        },
      };
    },

    async create(
      actor: QuizActor,
      input: QuizInput,
      opts: { publish: boolean; key?: string | undefined },
    ): Promise<
      { ok: true; id: string } | QuizInvalid | Fail<'forbidden' | 'key_taken'> | AlreadySaved
    > {
      if (!allowed(actor, 'quiz.create')) return { ok: false, error: 'forbidden' };
      if (opts.publish && !allowed(actor, 'quiz.publish')) return { ok: false, error: 'forbidden' };
      const fields = await clean(db, input, null);
      if (!fields.ok) return fields;
      const write = db.transaction(async (tx) => {
        const [row] = await tx
          .insert(quizzes)
          .values({
            ...(opts.key ? { id: opts.key } : {}),
            title: fields.title,
            intro: fields.intro,
            createdBy: actor.userId,
            ...placeColumns(input.place),
          })
          .returning({ id: quizzes.id });
        const id = row!.id;
        await writeQuestions(tx, id, fields.questions);
        await audit(tx, {
          actorId: actor.userId,
          action: 'quiz.create',
          entity: 'quiz',
          entityId: id,
        });
        if (opts.publish) {
          await publishIn(tx, actor, id);
          await audit(tx, {
            actorId: actor.userId,
            action: 'quiz.publish',
            entity: 'quiz',
            entityId: id,
          });
        }
        return { ok: true as const, id };
      });
      try {
        return await write;
      } catch (error) {
        // повтор после обрыва связи: тест с этим ключом уже создан
        const [saved] =
          opts.key && pgCode(error) === '23505'
            ? await db.select().from(quizzes).where(eq(quizzes.id, opts.key))
            : [];
        if (!saved) throw error;
        if (saved.createdBy !== actor.userId) return { ok: false, error: 'key_taken' };
        const published = saved.status === 'published';
        const same = sameContent(saved, await structureOf(db, saved.id), fields, input.place);
        return same && published === opts.publish
          ? { ok: true, id: saved.id }
          : { ok: false, error: 'already_saved', id: saved.id, published, same };
      }
    },

    /**
     * Черновик правится целиком (quiz.create); publish — сохранить и сразу
     * опубликовать в той же транзакции (quiz.publish): публикуется ровно то, что
     * сохранил преподаватель. У опубликованного (quiz.publish) меняются только
     * тексты и место: число вопросов, вариантов и верные ответы те же — иначе
     * прошлые попытки потеряли бы смысл. Тексты пишутся по id вопросов и
     * вариантов из формы; форма устарела (id не те) — changed.
     */
    async update(
      actor: QuizActor,
      rawId: string,
      input: QuizInput,
      /** seen — версия, с которой открыли форму: чужую правку не затираем. */
      opts: { publish?: boolean; seen?: Date | undefined } = {},
    ): Promise<
      { ok: true } | QuizInvalid | Fail<'forbidden' | 'not_found' | 'structure_locked' | 'changed'>
    > {
      if (!allowed(actor, 'quiz.create')) return { ok: false, error: 'forbidden' };
      if (opts.publish && !allowed(actor, 'quiz.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .select({
              status: quizzes.status,
              title: quizzes.title,
              intro: quizzes.intro,
              contentItemId: quizzes.contentItemId,
              collectionId: quizzes.collectionId,
              updatedAt: quizzes.updatedAt,
            })
            .from(quizzes)
            .where(eq(quizzes.id, id))
            .for('update');
          if (!row) return { ok: false as const, error: 'not_found' as const };
          const fields = await clean(tx, input, placeOf(row));
          if (!fields.ok) return fields;
          const current = await structureOf(tx, id);
          // тот же текст — не конфликт: так выглядит и повтор после обрыва связи
          if (opts.seen && row.updatedAt.getTime() !== opts.seen.getTime()) {
            const same = sameContent(row, current, fields, input.place);
            if (same && row.status === 'published') return { ok: true as const };
            if (!same) return { ok: false as const, error: 'changed' as const };
          }
          const quizFields = {
            title: fields.title,
            intro: fields.intro,
            ...placeColumns(input.place),
          };
          if (row.status === 'draft') {
            await tx.update(quizzes).set(quizFields).where(eq(quizzes.id, id));
            // попыток у черновика нет: вопросы проще записать заново
            await tx.delete(quizQuestions).where(eq(quizQuestions.quizId, id));
            await writeQuestions(tx, id, fields.questions);
            await audit(tx, {
              actorId: actor.userId,
              action: 'quiz.update',
              entity: 'quiz',
              entityId: id,
            });
            if (opts.publish) {
              // правку и публикацию разделяет блокировка строки: опубликуется записанное
              if (!(await publishIn(tx, actor, id)).ok) tx.rollback();
              await audit(tx, {
                actorId: actor.userId,
                action: 'quiz.publish',
                entity: 'quiz',
                entityId: id,
              });
            }
            return { ok: true as const };
          }
          if (!allowed(actor, 'quiz.publish')) {
            return { ok: false as const, error: 'forbidden' as const };
          }
          const shape =
            current.length === fields.questions.length &&
            current.every((q, i) => {
              const next = fields.questions[i]!;
              return (
                q.options.length === next.options.length &&
                q.options.every((o, j) => o.correct === next.options[j]!.correct)
              );
            });
          if (!shape) return { ok: false as const, error: 'structure_locked' as const };
          // те же вопросы и варианты на тех же местах — по id из формы
          const sameIds = current.every((q, i) => {
            const sent = input.questions[i]!;
            return (
              sent.id?.toLowerCase() === q.id &&
              q.options.every((o, j) => sent.options[j]!.id?.toLowerCase() === o.id)
            );
          });
          if (!sameIds) return { ok: false as const, error: 'changed' as const };

          // в журнал — только то, что поменялось, с прежним видом
          const before: Correction = { questions: [], options: [] };
          const after: Correction = { questions: [], options: [] };
          if (row.title !== fields.title) {
            before.title = row.title;
            after.title = fields.title;
          }
          if (row.intro !== fields.intro) {
            before.intro = row.intro;
            after.intro = fields.intro;
          }
          const renamed: Array<{ id: string; text: string }> = [];
          for (const [i, q] of current.entries()) {
            const next = fields.questions[i]!;
            if (q.text !== next.text || q.explanation !== next.explanation) {
              before.questions.push({ id: q.id, text: q.text, explanation: q.explanation });
              after.questions.push({ id: q.id, text: next.text, explanation: next.explanation });
              await tx
                .update(quizQuestions)
                .set({ text: next.text, explanation: next.explanation })
                .where(eq(quizQuestions.id, q.id));
            }
            for (const [j, o] of q.options.entries()) {
              const text = next.options[j]!.text;
              if (o.text === text) continue;
              before.options.push({ id: o.id, text: o.text, correct: o.correct });
              after.options.push({ id: o.id, text, correct: o.correct });
              renamed.push({ id: o.id, text });
            }
          }
          // в два шага: сначала временные тексты (id варианта), потом новые — так
          // обмен текстами двух вариантов не спотыкается об уникальный индекс
          for (const o of renamed) {
            await tx.update(quizOptions).set({ text: o.id }).where(eq(quizOptions.id, o.id));
          }
          for (const o of renamed) {
            await tx.update(quizOptions).set({ text: o.text }).where(eq(quizOptions.id, o.id));
          }
          await tx.update(quizzes).set(quizFields).where(eq(quizzes.id, id));
          await audit(tx, {
            actorId: actor.userId,
            action: 'quiz.correct',
            entity: 'quiz',
            entityId: id,
            before,
            after,
          });
          return { ok: true as const };
        });
      } catch (error) {
        // публикация в той же транзакции не прошла — черновик как был
        if (error instanceof TransactionRollbackError) return { ok: false, error: 'not_found' };
        throw error;
      }
    },

    /** seen — версия черновика (TeamQuiz.version), которую видел преподаватель. */
    async publish(
      actor: QuizActor,
      rawId: string,
      seen: Date,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'changed'>> {
      if (!allowed(actor, 'quiz.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const r = await publishIn(tx, actor, id, seen);
        if (!r.ok) return r;
        if (r.done) {
          await audit(tx, {
            actorId: actor.userId,
            action: 'quiz.publish',
            entity: 'quiz',
            entityId: id,
          });
        }
        return { ok: true as const };
      });
    },

    /** Обратно в черновики — только пока тест никто не проходил. */
    async unpublish(
      actor: QuizActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'has_attempts'>> {
      if (!allowed(actor, 'quiz.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .select({ status: quizzes.status, attempts: quizzes.attempts })
            .from(quizzes)
            .where(eq(quizzes.id, id))
            .for('update');
          if (!row) return { ok: false as const, error: 'not_found' as const };
          if (row.attempts > 0) return { ok: false as const, error: 'has_attempts' as const };
          if (row.status === 'draft') return { ok: true as const };
          await tx.update(quizzes).set({ status: 'draft' }).where(eq(quizzes.id, id));
          await audit(tx, {
            actorId: actor.userId,
            action: 'quiz.unpublish',
            entity: 'quiz',
            entityId: id,
          });
          return { ok: true as const };
        });
      } catch (error) {
        // попытку сдали, пока снимали (правило базы)
        if (pgCode(error) === '23514') return { ok: false, error: 'has_attempts' };
        throw error;
      }
    },

    /** Удалить с попытками. Черновик — кто создаёт тесты; опубликованный — teacher. */
    async remove(
      actor: QuizActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'quiz.create')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: quizzes.status, title: quizzes.title })
          .from(quizzes)
          .where(eq(quizzes.id, id))
          .for('update');
        if (!row) return { ok: false as const, error: 'not_found' as const };
        if (row.status !== 'draft' && !allowed(actor, 'quiz.publish')) {
          return { ok: false as const, error: 'forbidden' as const };
        }
        await tx.delete(quizzes).where(eq(quizzes.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'quiz.delete',
          entity: 'quiz',
          entityId: id,
          before: { title: row.title, status: row.status },
        });
        return { ok: true as const };
      });
    },

    /** Черновиков ждут публикации — строка на «Сегодня» у преподавателя. */
    async draftCount(actor: QuizActor): Promise<number> {
      if (!allowed(actor, 'quiz.publish')) return 0;
      return db.$count(quizzes, eq(quizzes.status, 'draft'));
    },
  });
}

export type Quizzes = ReturnType<typeof createQuizzes>;
