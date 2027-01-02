import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import {
  pollOptions,
  polls,
  pollVotes,
  quizAttemptAnswers,
  quizAttempts,
  quizOptions,
  quizQuestions,
  quizzes,
  users,
} from '../src/schema';
import { startTestDb } from './setup-db';

/**
 * Правила опросов и тестов в самой базе (ADR 0019): даже ошибка в коде сайта не
 * даст проголосовать в закрытом опросе, переписать варианты после голосов,
 * опубликовать тест не преподавателю или засчитать неверный ответ.
 */

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
let assistant: string;
let listener: string;

type Role = 'teacher' | 'editor' | 'assistant' | 'listener';

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  teacher = await createUser('teacher');
  editor = await createUser('editor');
  assistant = await createUser('assistant');
  listener = await createUser('listener');
});
afterAll(async () => stop?.());

type PgError = { code?: string | undefined; message: string };

/** Ошибка Postgres: у запроса Drizzle — в cause, у запроса драйвера — сама ошибка. */
async function pgError(promise: Promise<unknown>): Promise<PgError> {
  try {
    await promise;
  } catch (error) {
    const e = error as PgError & { cause?: PgError };
    return e.cause ?? { code: e.code, message: e.message };
  }
  throw new Error('expected a database error');
}

async function createUser(role: Role): Promise<string> {
  const [row] = await db.insert(users).values({ role }).returning({ id: users.id });
  return row!.id;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let voterSeq = 0;
/** Метка голосующего: 43 знака base64url, как HMAC на сайте. */
const voter = () => `v${String(++voterSeq).padStart(42, '0')}`;

// ── Опросы ────────────────────────────────────────────────────────────────────

async function draftPoll(options = ['Да', 'Нет'], multiple = false) {
  const [row] = await db
    .insert(polls)
    .values({ question: 'Какую книгу читать дальше?', multiple, createdBy: assistant })
    .returning({ id: polls.id });
  const ids = await db
    .insert(pollOptions)
    .values(options.map((text, position) => ({ pollId: row!.id, position, text })))
    .returning({ id: pollOptions.id });
  return { id: row!.id, options: ids.map((o) => o.id) };
}

const publishPoll = (id: string, by = teacher) =>
  db.update(polls).set({ status: 'published', publishedBy: by }).where(eq(polls.id, id));

async function openPoll(options?: string[], multiple?: boolean) {
  const poll = await draftPoll(options, multiple);
  await publishPoll(poll.id);
  return poll;
}

const vote = (pollId: string, who: string, optionIds: string[]) =>
  db.insert(pollVotes).values({ pollId, voter: who, optionIds });

async function pollRow(id: string) {
  const [row] = await db.select().from(polls).where(eq(polls.id, id));
  return row!;
}

describe('опрос: создание и публикация', () => {
  it('создаётся только черновиком; счётчик и дату публикации ставит база', async () => {
    const e = await pgError(
      db.insert(polls).values({ question: 'Сразу на сайт?', status: 'published' }),
    );
    expect(e.message).toMatch(/created as a draft/);

    const [row] = await db
      .insert(polls)
      .values({ question: 'С подделкой', voters: 7, publishedAt: new Date('2020-01-01') })
      .returning();
    expect(row!.voters).toBe(0);
    expect(row!.publishedAt).toBeNull();
  });

  it('публикует преподаватель или редактор, но не помощник и не слушатель', async () => {
    for (const by of [assistant, listener]) {
      const { id } = await draftPoll();
      expect((await pgError(publishPoll(id, by))).message).toMatch(/teacher or an editor/);
    }
    const { id } = await draftPoll();
    await publishPoll(id, editor);
    expect((await pollRow(id)).status).toBe('published');
  });

  it('удалённый или заблокированный преподаватель не публикует', async () => {
    const gone = await createUser('teacher');
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, gone));
    const blocked = await createUser('teacher');
    await db.update(users).set({ status: 'blocked' }).where(eq(users.id, blocked));
    for (const by of [gone, blocked]) {
      const { id } = await draftPoll();
      expect((await pgError(publishPoll(id, by))).message).toMatch(/teacher or an editor/);
    }
  });

  it('для публикации нужно хотя бы два варианта', async () => {
    const { id } = await draftPoll(['Один']);
    expect((await pgError(publishPoll(id))).message).toMatch(/at least two options/);
  });

  it('дату публикации ставит база; при новой публикации — новую', async () => {
    const { id } = await draftPoll();
    await db
      .update(polls)
      .set({ status: 'published', publishedBy: teacher, publishedAt: new Date('2020-01-01') })
      .where(eq(polls.id, id));
    const first = (await pollRow(id)).publishedAt!;
    expect(Math.abs(first.getTime() - Date.now())).toBeLessThan(60_000);

    await db.update(polls).set({ status: 'draft' }).where(eq(polls.id, id));
    await pause(20);
    await publishPoll(id);
    expect((await pollRow(id)).publishedAt!.getTime()).toBeGreaterThan(first.getTime());
  });

  it('у опубликованного опроса не меняются вопрос, варианты и «несколько ответов»', async () => {
    const { id, options } = await openPoll(['Да', 'Нет', 'Не знаю']);
    for (const change of [
      db.update(polls).set({ question: 'Другой вопрос' }).where(eq(polls.id, id)),
      db.update(polls).set({ multiple: true }).where(eq(polls.id, id)),
      db.update(pollOptions).set({ text: 'Конечно' }).where(eq(pollOptions.id, options[0]!)),
      db.insert(pollOptions).values({ pollId: id, position: 3, text: 'Ещё' }),
      db.delete(pollOptions).where(eq(pollOptions.id, options[2]!)),
    ]) {
      expect((await pgError(change)).message).toMatch(/published poll/);
    }
    // срок можно сдвинуть: завершить раньше или продлить
    await db
      .update(polls)
      .set({ closesAt: new Date(Date.now() + 86_400_000) })
      .where(eq(polls.id, id));
  });

  it('вариант не переходит в другой опрос; черновик правится свободно', async () => {
    const a = await draftPoll(['Да', 'Нет']);
    const b = await draftPoll(['Да', 'Нет']);
    const e = await pgError(
      db.update(pollOptions).set({ pollId: b.id }).where(eq(pollOptions.id, a.options[0]!)),
    );
    expect(e.message).toMatch(/stays in its poll/);
    await db.update(pollOptions).set({ text: 'Конечно' }).where(eq(pollOptions.id, a.options[0]!));
    await db.delete(pollOptions).where(eq(pollOptions.id, a.options[1]!));
    await db.insert(pollOptions).values({ pollId: a.id, position: 1, text: 'Нет' });
  });

  it('варианты без повторов (без учёта регистра) и не больше десяти', async () => {
    const { id } = await draftPoll(['Да']);
    expect(
      (await pgError(db.insert(pollOptions).values({ pollId: id, position: 1, text: 'да' }))).code,
    ).toBe('23505');
    expect(
      (await pgError(db.insert(pollOptions).values({ pollId: id, position: 10, text: 'Ещё' })))
        .message,
    ).toMatch(/poll_options_position/);
    expect(
      (await pgError(db.insert(pollOptions).values({ pollId: id, position: 1, text: ' Нет' })))
        .message,
    ).toMatch(/poll_options_text/);
  });

  it('опрос — к уроку или к плейлисту, но не к обоим сразу', async () => {
    const e = await pgError(
      db.execute(sql`
        INSERT INTO polls (id, question, content_item_id, collection_id)
        VALUES (gen_random_uuid(), 'Оба места', gen_random_uuid(), gen_random_uuid())`),
    );
    expect(e.message).toMatch(/polls_one_place/);
  });
});

describe('опрос: голоса', () => {
  it('голосуют только в опубликованном и не завершённом опросе', async () => {
    const draft = await draftPoll();
    expect((await pgError(vote(draft.id, voter(), [draft.options[0]!]))).message).toMatch(
      /not open/,
    );

    const closed = await openPoll();
    await db
      .update(polls)
      .set({ closesAt: new Date(Date.now() - 1000) })
      .where(eq(polls.id, closed.id));
    expect((await pgError(vote(closed.id, voter(), [closed.options[0]!]))).message).toMatch(
      /not open/,
    );
  });

  it('счётчик голосов ведёт база; вручную его не поменять', async () => {
    const { id, options } = await openPoll();
    await vote(id, voter(), [options[0]!]);
    await vote(id, voter(), [options[1]!]);
    expect((await pollRow(id)).voters).toBe(2);
    const e = await pgError(db.update(polls).set({ voters: 100 }).where(eq(polls.id, id)));
    expect(e.message).toMatch(/counted by the database/);
  });

  it('варианты — только этого опроса, без повторов; в обычном опросе — один', async () => {
    const { id, options } = await openPoll(['А', 'Б', 'В']);
    const other = await openPoll();
    for (const choice of [
      [other.options[0]!],
      [options[0]!, options[0]!],
      [options[0]!, options[1]!],
    ]) {
      expect((await pgError(vote(id, voter(), choice))).message).toMatch(
        /options of this poll|takes one option/,
      );
    }
    // пустой голос: в обычном опросе его ловит триггер, в опросе «несколько» — CHECK
    expect((await pgError(vote(id, voter(), []))).message).toMatch(/takes one option/);
    const many = await openPoll(['А', 'Б', 'В'], true);
    expect((await pgError(vote(many.id, voter(), []))).message).toMatch(/poll_votes_choice/);

    await vote(many.id, voter(), [many.options[0]!, many.options[2]!]);
    expect((await pollRow(many.id)).voters).toBe(1);
  });

  it('один голос на человека; ответ можно изменить, пока опрос открыт', async () => {
    const { id, options } = await openPoll();
    const me = voter();
    await vote(id, me, [options[0]!]);
    expect((await pgError(vote(id, me, [options[1]!]))).code).toBe('23505');
    const change = () =>
      db
        .update(pollVotes)
        .set({ optionIds: [options[1]!] })
        .where(and(eq(pollVotes.pollId, id), eq(pollVotes.voter, me)));
    await change();
    expect((await pollRow(id)).voters).toBe(1);

    await db
      .update(polls)
      .set({ closesAt: new Date(Date.now() - 1000) })
      .where(eq(polls.id, id));
    expect((await pgError(change())).message).toMatch(/not open/);
  });

  it('голос не переносится и не отзывается, но уходит вместе с опросом', async () => {
    const { id, options } = await openPoll();
    const other = await openPoll();
    const me = voter();
    await vote(id, me, [options[0]!]);
    const where = and(eq(pollVotes.pollId, id), eq(pollVotes.voter, me));
    expect(
      (await pgError(db.update(pollVotes).set({ voter: voter() }).where(where))).message,
    ).toMatch(/stays with its poll/);
    expect(
      (await pgError(db.update(pollVotes).set({ pollId: other.id }).where(where))).message,
    ).toMatch(/stays with its poll/);
    expect((await pgError(db.delete(pollVotes).where(where))).message).toMatch(/not withdrawn/);

    await db.delete(polls).where(eq(polls.id, id));
    expect(await db.$count(pollVotes, eq(pollVotes.pollId, id))).toBe(0);
    expect(await db.$count(pollOptions, eq(pollOptions.pollId, id))).toBe(0);
  });

  it('снятый с публикации опрос забывает, кто публиковал', async () => {
    const poll = await draftPoll();
    await publishPoll(poll.id);
    await db.update(polls).set({ status: 'draft' }).where(eq(polls.id, poll.id));
    const [row] = await db.select().from(polls).where(eq(polls.id, poll.id));
    expect(row?.publishedBy).toBeNull();
    expect(
      (await pgError(db.update(polls).set({ status: 'published' }).where(eq(polls.id, poll.id))))
        .message,
    ).toMatch(/only a teacher or an editor publishes/);
  });

  it('опрос с голосами не снимается с публикации; без голосов — снимается', async () => {
    const empty = await openPoll();
    await db.update(polls).set({ status: 'draft' }).where(eq(polls.id, empty.id));
    expect((await pollRow(empty.id)).status).toBe('draft');

    const { id, options } = await openPoll();
    await vote(id, voter(), [options[0]!]);
    const e = await pgError(db.update(polls).set({ status: 'draft' }).where(eq(polls.id, id)));
    expect(e.message).toMatch(/with votes stays published/);
  });

  it('метка голосующего — только вида HMAC', async () => {
    const { id, options } = await openPoll();
    for (const who of [teacher, 'short', `${'a'.repeat(42)}=`]) {
      expect((await pgError(vote(id, who, [options[0]!]))).message).toMatch(/poll_votes_voter/);
    }
  });

  it('одновременные голоса считаются все', async () => {
    const { id, options } = await openPoll();
    await Promise.all(Array.from({ length: 8 }, (_, i) => vote(id, voter(), [options[i % 2]!])));
    expect((await pollRow(id)).voters).toBe(8);
  });

  it('снятие с публикации ждёт голос, который идёт сейчас, и не проходит', async () => {
    const { id, options } = await openPoll();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const voting = db.transaction(async (tx) => {
      await tx.insert(pollVotes).values({ pollId: id, voter: voter(), optionIds: [options[0]!] });
      await gate;
    });
    await pause(300);
    const unpublish = pgError(db.update(polls).set({ status: 'draft' }).where(eq(polls.id, id)));
    await pause(300);
    release();
    await voting;
    expect((await unpublish).message).toMatch(/with votes stays published/);
  });

  it('при REPEATABLE READ снятие с публикации не проходит по старому снимку', async () => {
    const { id, options } = await openPoll();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const voting = db.transaction(async (tx) => {
      await tx.insert(pollVotes).values({ pollId: id, voter: voter(), optionIds: [options[0]!] });
      await gate;
    });
    await pause(300);
    const unpublish = pgError(
      db.transaction(
        async (tx) => {
          await tx.execute(sql`SELECT 1`); // снимок — до того, как голос зафиксирован
          await tx.update(polls).set({ status: 'draft' }).where(eq(polls.id, id));
        },
        { isolationLevel: 'repeatable read' },
      ),
    );
    await pause(300);
    release();
    await voting;
    expect((await unpublish).code).toBe('40001');
    expect((await pollRow(id)).status).toBe('published');
  });

  it('публикация ждёт правку вариантов, которая идёт сейчас', async () => {
    const { id, options } = await draftPoll(['Да', 'Нет']);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const editing = db.transaction(async (tx) => {
      await tx.delete(pollOptions).where(eq(pollOptions.id, options[1]!));
      await gate;
    });
    await pause(300);
    const publishing = pgError(publishPoll(id));
    await pause(300);
    release();
    await editing;
    expect((await publishing).message).toMatch(/at least two options/);
  });
});

// ── Тесты ─────────────────────────────────────────────────────────────────────

type Draft = { text: string; options: Array<{ text: string; correct?: boolean }> };

const TWO: Draft[] = [
  {
    text: 'Сколько обязательных молитв в день?',
    options: [{ text: 'Три' }, { text: 'Пять', correct: true }],
  },
  {
    text: 'Какие месяцы запретные?',
    options: [
      { text: 'Мухаррам', correct: true },
      { text: 'Раджаб', correct: true },
      { text: 'Рамадан' },
    ],
  },
];

async function draftQuiz(questions: Draft[] = TWO) {
  const [row] = await db
    .insert(quizzes)
    .values({ title: 'Основы', createdBy: editor })
    .returning({ id: quizzes.id });
  const made: Array<{ id: string; options: string[]; correct: string[] }> = [];
  for (const [position, q] of questions.entries()) {
    const [question] = await db
      .insert(quizQuestions)
      .values({ quizId: row!.id, position, text: q.text })
      .returning({ id: quizQuestions.id });
    const options =
      q.options.length === 0
        ? []
        : await db
            .insert(quizOptions)
            .values(
              q.options.map((o, i) => ({
                questionId: question!.id,
                position: i,
                text: o.text,
                correct: o.correct ?? false,
              })),
            )
            .returning({ id: quizOptions.id, correct: quizOptions.correct });
    made.push({
      id: question!.id,
      options: options.map((o) => o.id),
      correct: options.filter((o) => o.correct).map((o) => o.id),
    });
  }
  return { id: row!.id, questions: made };
}

const publishQuiz = (id: string, by = teacher) =>
  db.update(quizzes).set({ status: 'published', publishedBy: by }).where(eq(quizzes.id, id));

async function openQuiz(questions?: Draft[]) {
  const quiz = await draftQuiz(questions);
  await publishQuiz(quiz.id);
  return quiz;
}

async function quizRow(id: string) {
  const [row] = await db.select().from(quizzes).where(eq(quizzes.id, id));
  return row!;
}

/** Попытка в одной транзакции: строка попытки и ответы; score и total — как скажут. */
function takeQuiz(
  quizId: string,
  userId: string,
  answers: Array<{ questionId: string; optionIds: string[]; correct?: boolean }>,
  result: { score: number; total: number },
) {
  return db.transaction(async (tx) => {
    const [attempt] = await tx
      .insert(quizAttempts)
      .values({ quizId, userId, ...result })
      .returning({ id: quizAttempts.id });
    if (answers.length > 0) {
      await tx.insert(quizAttemptAnswers).values(
        answers.map((a) => ({
          attemptId: attempt!.id,
          questionId: a.questionId,
          optionIds: a.optionIds,
          correct: a.correct ?? false,
        })),
      );
    }
    return attempt!.id;
  });
}

/** Все ответы верные. */
const rightAnswers = (quiz: Awaited<ReturnType<typeof draftQuiz>>) =>
  quiz.questions.map((q) => ({ questionId: q.id, optionIds: q.correct }));

describe('тест: создание и публикация', () => {
  it('создаётся только черновиком; счётчик и дату публикации ставит база', async () => {
    const e = await pgError(db.insert(quizzes).values({ title: 'Сразу', status: 'published' }));
    expect(e.message).toMatch(/created as a draft/);
    const [row] = await db
      .insert(quizzes)
      .values({ title: 'С подделкой', attempts: 9, publishedAt: new Date('2020-01-01') })
      .returning();
    expect(row!.attempts).toBe(0);
    expect(row!.publishedAt).toBeNull();
  });

  it('публикует только преподаватель', async () => {
    for (const by of [editor, assistant, listener]) {
      const { id } = await draftQuiz();
      expect((await pgError(publishQuiz(id, by))).message).toMatch(/only a teacher/);
    }
    const { id } = await draftQuiz();
    await publishQuiz(id);
    const row = await quizRow(id);
    expect(row.status).toBe('published');
    expect(Math.abs(row.publishedAt!.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('для публикации у каждого вопроса два варианта и хотя бы один верный', async () => {
    for (const questions of [
      [],
      [{ text: 'Без вариантов', options: [] }],
      [{ text: 'Один вариант', options: [{ text: 'Да', correct: true }] }],
      [{ text: 'Нет верного', options: [{ text: 'Да' }, { text: 'Нет' }] }],
      [TWO[0]!, { text: 'Второй без верного', options: [{ text: 'А' }, { text: 'Б' }] }],
    ] satisfies Draft[][]) {
      const { id } = await draftQuiz(questions);
      expect((await pgError(publishQuiz(id))).message).toMatch(/every question needs two options/);
    }
  });

  it('в опубликованном тесте правятся тексты, но не вопросы, варианты и верные ответы', async () => {
    const quiz = await openQuiz();
    const [q1, q2] = quiz.questions;
    // опечатки поправить можно
    await db
      .update(quizzes)
      .set({ title: 'Основы веры', intro: 'Пять вопросов' })
      .where(eq(quizzes.id, quiz.id));
    await db
      .update(quizQuestions)
      .set({ text: 'Сколько обязательных молитв в сутки?', explanation: 'Пять.' })
      .where(eq(quizQuestions.id, q1!.id));
    await db
      .update(quizOptions)
      .set({ text: 'Три раза' })
      .where(eq(quizOptions.id, q1!.options[0]!));

    for (const change of [
      db.insert(quizQuestions).values({ quizId: quiz.id, position: 2, text: 'Новый' }),
      db.delete(quizQuestions).where(eq(quizQuestions.id, q2!.id)),
      db.update(quizQuestions).set({ position: 5 }).where(eq(quizQuestions.id, q2!.id)),
      db.insert(quizOptions).values({ questionId: q1!.id, position: 2, text: 'Шесть' }),
      db.delete(quizOptions).where(eq(quizOptions.id, q2!.options[2]!)),
      db.update(quizOptions).set({ correct: true }).where(eq(quizOptions.id, q1!.options[0]!)),
      db.update(quizOptions).set({ position: 4 }).where(eq(quizOptions.id, q1!.options[0]!)),
    ]) {
      expect((await pgError(change)).message).toMatch(/published quiz keeps/);
    }
  });

  it('вопрос и вариант не переходят в чужой тест', async () => {
    const a = await draftQuiz();
    const b = await draftQuiz();
    expect(
      (
        await pgError(
          db
            .update(quizQuestions)
            .set({ quizId: b.id })
            .where(eq(quizQuestions.id, a.questions[0]!.id)),
        )
      ).message,
    ).toMatch(/stays in its quiz/);
    expect(
      (
        await pgError(
          db
            .update(quizOptions)
            .set({ questionId: b.questions[0]!.id })
            .where(eq(quizOptions.id, a.questions[0]!.options[0]!)),
        )
      ).message,
    ).toMatch(/stays with its question/);
  });

  it('удаление теста убирает вопросы, варианты и попытки', async () => {
    const quiz = await openQuiz();
    await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    await db.delete(quizzes).where(eq(quizzes.id, quiz.id));
    const { rows } = await db.execute<{ n: string }>(sql`
      SELECT (SELECT count(*) FROM quiz_questions WHERE quiz_id = ${quiz.id})
           + (SELECT count(*) FROM quiz_attempts WHERE quiz_id = ${quiz.id}) AS n`);
    expect(Number(rows[0]!.n)).toBe(0);
  });
});

describe('тест: попытки', () => {
  it('проходят только опубликованный тест; счётчик ведёт база', async () => {
    const draft = await draftQuiz();
    expect(
      (await pgError(takeQuiz(draft.id, listener, rightAnswers(draft), { score: 2, total: 2 })))
        .message,
    ).toMatch(/not published/);

    const quiz = await openQuiz();
    await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    expect((await quizRow(quiz.id)).attempts).toBe(1);
    expect(
      (await pgError(db.update(quizzes).set({ attempts: 0 }).where(eq(quizzes.id, quiz.id))))
        .message,
    ).toMatch(/counted by the database/);
  });

  it('верно ли — решает база: нужны ровно все верные варианты', async () => {
    const quiz = await openQuiz();
    const [q1, q2] = quiz.questions;
    const id = await takeQuiz(
      quiz.id,
      listener,
      [
        // сайт ошибся и пометил неверный ответ верным
        { questionId: q1!.id, optionIds: [q1!.options[0]!], correct: true },
        // из двух верных выбран один — не засчитано
        { questionId: q2!.id, optionIds: [q2!.correct[0]!] },
      ],
      { score: 0, total: 2 },
    );
    const marks = await db
      .select({ correct: quizAttemptAnswers.correct })
      .from(quizAttemptAnswers)
      .where(eq(quizAttemptAnswers.attemptId, id));
    expect(marks.every((m) => !m.correct)).toBe(true);
  });

  it('счёт и число вопросов сверяются с ответами при завершении транзакции', async () => {
    const quiz = await openQuiz();
    for (const [answers, result] of [
      [rightAnswers(quiz), { score: 1, total: 2 }], // счёт занижен
      [rightAnswers(quiz).slice(0, 1), { score: 1, total: 2 }], // ответили не на всё
      [[], { score: 0, total: 2 }],
    ] as const) {
      expect((await pgError(takeQuiz(quiz.id, listener, [...answers], result))).message).toMatch(
        /score must match/,
      );
    }
    expect(
      (await pgError(takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 3 })))
        .message,
    ).toMatch(/total is the number of questions|quiz_attempts_score/);
    expect((await quizRow(quiz.id)).attempts).toBe(0);
  });

  it('варианты — только этого вопроса, вопрос — только этого теста, без повторов', async () => {
    const quiz = await openQuiz();
    const other = await openQuiz();
    const [q1, q2] = quiz.questions;
    for (const answers of [
      [
        { questionId: q1!.id, optionIds: [q2!.options[0]!] },
        { questionId: q2!.id, optionIds: q2!.correct },
      ],
      [
        { questionId: q1!.id, optionIds: [q1!.options[1]!, q1!.options[1]!] },
        { questionId: q2!.id, optionIds: q2!.correct },
      ],
      [
        { questionId: other.questions[0]!.id, optionIds: other.questions[0]!.correct },
        { questionId: q2!.id, optionIds: q2!.correct },
      ],
    ]) {
      expect(
        (await pgError(takeQuiz(quiz.id, listener, answers, { score: 1, total: 2 }))).message,
      ).toMatch(/options of this question|not from this quiz/);
    }
  });

  it('попытка и ответы не меняются; ответ не добавить позже', async () => {
    const quiz = await openQuiz();
    const id = await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    expect(
      (await pgError(db.update(quizAttempts).set({ score: 0 }).where(eq(quizAttempts.id, id))))
        .message,
    ).toMatch(/never changes/);
    expect(
      (
        await pgError(
          db
            .update(quizAttemptAnswers)
            .set({ optionIds: [quiz.questions[0]!.options[0]!] })
            .where(eq(quizAttemptAnswers.attemptId, id)),
        )
      ).message,
    ).toMatch(/never changes/);
    expect(
      (
        await pgError(
          db.insert(quizAttemptAnswers).values({
            attemptId: id,
            questionId: quiz.questions[0]!.id,
            optionIds: quiz.questions[0]!.correct,
            correct: true,
          }),
        )
      ).code,
    ).toBe('23505');
  });

  it('ответ не удалить, пока есть попытка и вопрос; с попыткой и с тестом — уходит', async () => {
    const quiz = await openQuiz();
    const id = await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    const questionId = quiz.questions[0]!.id;
    expect(
      (
        await pgError(
          db
            .delete(quizAttemptAnswers)
            .where(
              and(
                eq(quizAttemptAnswers.attemptId, id),
                eq(quizAttemptAnswers.questionId, questionId),
              ),
            ),
        )
      ).message,
    ).toMatch(/never changes/);
    // попытка уходит целиком — вместе с ответами (так уходит удалённый слушатель)
    await db.delete(quizAttempts).where(eq(quizAttempts.id, id));
    const left = await db
      .select()
      .from(quizAttemptAnswers)
      .where(eq(quizAttemptAnswers.attemptId, id));
    expect(left).toEqual([]);
    // и тест — вместе с попытками и ответами
    const other = await openQuiz();
    const again = await takeQuiz(other.id, listener, rightAnswers(other), { score: 2, total: 2 });
    await db.delete(quizzes).where(eq(quizzes.id, other.id));
    expect(
      await db.select().from(quizAttemptAnswers).where(eq(quizAttemptAnswers.attemptId, again)),
    ).toEqual([]);
  });

  it('снятый с публикации тест забывает, кто публиковал: снова опубликовать — только с автором публикации', async () => {
    const quiz = await openQuiz();
    await db.update(quizzes).set({ status: 'draft' }).where(eq(quizzes.id, quiz.id));
    expect((await quizRow(quiz.id)).publishedBy).toBeNull();
    expect(
      (
        await pgError(
          db.update(quizzes).set({ status: 'published' }).where(eq(quizzes.id, quiz.id)),
        )
      ).message,
    ).toMatch(/only a teacher publishes/);
    await publishQuiz(quiz.id);
    expect((await quizRow(quiz.id)).publishedBy).toBe(teacher);
  });

  it('тест, который проходили, не снимается с публикации; без попыток — снимается', async () => {
    const empty = await openQuiz();
    await db.update(quizzes).set({ status: 'draft' }).where(eq(quizzes.id, empty.id));
    expect((await quizRow(empty.id)).status).toBe('draft');

    const quiz = await openQuiz();
    await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    expect(
      (await pgError(db.update(quizzes).set({ status: 'draft' }).where(eq(quizzes.id, quiz.id))))
        .message,
    ).toMatch(/was taken stays published/);
  });

  it('удалённый слушатель уносит свои попытки, счётчик уменьшается', async () => {
    const quiz = await openQuiz();
    const someone = await createUser('listener');
    await takeQuiz(quiz.id, someone, rightAnswers(quiz), { score: 2, total: 2 });
    await takeQuiz(quiz.id, listener, rightAnswers(quiz), { score: 2, total: 2 });
    expect((await quizRow(quiz.id)).attempts).toBe(2);
    await db.delete(users).where(eq(users.id, someone));
    expect((await quizRow(quiz.id)).attempts).toBe(1);
  });

  it('при REPEATABLE READ снятие с публикации не проходит по старому снимку', async () => {
    const quiz = await openQuiz();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const taking = db.transaction(async (tx) => {
      const [attempt] = await tx
        .insert(quizAttempts)
        .values({ quizId: quiz.id, userId: listener, score: 2, total: 2 })
        .returning({ id: quizAttempts.id });
      await tx
        .insert(quizAttemptAnswers)
        .values(rightAnswers(quiz).map((a) => ({ ...a, attemptId: attempt!.id, correct: true })));
      await gate;
    });
    await pause(300);
    const unpublish = pgError(
      db.transaction(
        async (tx) => {
          await tx.execute(sql`SELECT 1`);
          await tx.update(quizzes).set({ status: 'draft' }).where(eq(quizzes.id, quiz.id));
        },
        { isolationLevel: 'repeatable read' },
      ),
    );
    await pause(300);
    release();
    await taking;
    expect((await unpublish).code).toBe('40001');
    expect((await quizRow(quiz.id)).status).toBe('published');
  });
});
