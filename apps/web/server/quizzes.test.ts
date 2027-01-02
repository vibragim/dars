import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { ROLES, type Role } from '@it/shared';
import { startTestDb } from '../test/db';
import { addDays, dateIn, dayStart } from '@/lib/zone-time';
import { ServiceFailure } from './service-failure';
import {
  createQuizzes,
  quizActor,
  QUIZ_SUBMIT_LIMIT,
  type QuizActor,
  type QuizInput,
  type Quizzes,
  type TeamQuiz,
} from './quizzes';

/**
 * Тесты знаний (ADR 0019). Проходят вошедшие с подтверждённой почтой (ТЗ);
 * верные ответы уходят из сервиса только в итогах сданной попытки. Права по
 * матрице: quiz.create — teacher, editor, assistant (черновики); quiz.publish —
 * только teacher (это проверка знаний по религиозному материалу). Команда
 * видит только общие числа, без чьих-то результатов.
 */

const ZONE = 'Europe/Moscow';

let db: Database;
let stop: () => Promise<void>;
let clock: Date;
let service: Quizzes;
let n = 0;
const people = new Map<Role, QuizActor>();
let unverified: QuizActor;
let second: QuizActor;

const CREATORS: Role[] = ['teacher', 'editor', 'assistant'];
const as = (role: Role): QuizActor =>
  people.get(role) ?? { userId: '00000000-0000-4000-8000-000000000000', role };

async function person(role: Exclude<Role, 'guest'>, verified = true): Promise<QuizActor> {
  n += 1;
  const email = `quiz${n}@example.test`;
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  await db.insert(schema.authIdentities).values({
    userId: u!.id,
    provider: 'email',
    subject: email,
    email,
    emailVerifiedAt: verified ? new Date() : null,
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
  });
  return { userId: u!.id, role };
}

const EXPLAIN = 'Пояснение: в хадисе сказано прямо.';

/** Три вопроса: второй — с двумя верными вариантами. */
const input = (over: Partial<QuizInput> = {}): QuizInput => ({
  title: 'Урок 1: проверьте себя',
  intro: 'Три вопроса по уроку.',
  questions: [
    {
      text: 'Сколько столпов ислама?',
      explanation: EXPLAIN,
      options: [
        { text: 'Три', correct: false },
        { text: 'Пять', correct: true },
        { text: 'Семь', correct: false },
      ],
    },
    {
      text: 'Что из этого — обязательные молитвы?',
      explanation: null,
      options: [
        { text: 'Утренняя', correct: true },
        { text: 'Вечерняя', correct: true },
        { text: 'Ночная добровольная', correct: false },
      ],
    },
    {
      text: 'Месяц поста?',
      explanation: null,
      options: [
        { text: 'Рамадан', correct: true },
        { text: 'Шаабан', correct: false },
      ],
    },
  ],
  place: null,
  ...over,
});

async function created(over: Partial<QuizInput> = {}, by: Role = 'teacher') {
  const r = await service.create(as(by), input(over), { publish: false });
  if (!r.ok) throw new Error(`create failed: ${JSON.stringify(r)}`);
  return r.id;
}

/** Версия черновика, которую видит преподаватель (ADR 0019): с ней он и публикует. */
async function version(id: string): Promise<Date> {
  const quiz = await service.teamGet(as('teacher'), id);
  return new Date(quiz!.version);
}

async function published(over: Partial<QuizInput> = {}) {
  const id = await created(over);
  const r = await service.publish(as('teacher'), id, await version(id));
  if (!r.ok) throw new Error(`publish failed: ${r.error}`);
  return id;
}

/** Ответы по текстам вариантов: [['Пять'], ['Утренняя', 'Вечерняя'], ['Рамадан']]. */
async function answers(id: string, picks: string[][]) {
  const quiz = await service.forTaking(as('listener'), id);
  if (!quiz) throw new Error('no quiz');
  return quiz.questions.map((q, i) => ({
    questionId: q.id,
    optionIds: (picks[i] ?? []).map((text) => q.options.find((o) => o.text === text)!.id),
  }));
}

const RIGHT = [['Пять'], ['Утренняя', 'Вечерняя'], ['Рамадан']];

/** Тест из кабинета обратно в форму — с id вопросов и вариантов. */
const asInput = (quiz: TeamQuiz): QuizInput => ({
  title: quiz.title,
  intro: quiz.intro,
  place: null,
  questions: quiz.questions.map((q) => ({
    id: q.id,
    text: q.text,
    explanation: q.explanation,
    options: q.options.map((o) => ({ id: o.id, text: o.text, correct: o.correct })),
  })),
});

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  for (const role of [
    'teacher',
    'admin',
    'editor',
    'moderator',
    'assistant',
    'listener',
  ] as const) {
    people.set(role, await person(role));
  }
  unverified = await person('listener', false);
  second = await person('listener');
});
afterAll(async () => stop?.());

beforeEach(async () => {
  clock = new Date();
  service = createQuizzes({ db, now: () => clock });
  await db.execute(sql`DELETE FROM quizzes`);
  await db.execute(sql`DELETE FROM feature_flags WHERE key = 'quizzes'`);
});

describe('права по матрице', () => {
  it('черновик создают teacher, editor и assistant; остальные — нет', async () => {
    for (const role of ROLES) {
      const r = await service.create(as(role), input(), { publish: false });
      expect([role, r.ok]).toEqual([role, CREATORS.includes(role)]);
      if (!r.ok) expect(r).toEqual({ ok: false, error: 'forbidden' });
    }
  });

  it('публикует и снимает с публикации только teacher', async () => {
    for (const role of ROLES) {
      const id = await created();
      const r = await service.publish(as(role), id, await version(id));
      expect([role, r.ok]).toEqual([role, role === 'teacher']);
      if (role !== 'teacher') {
        expect(r).toEqual({ ok: false, error: 'forbidden' });
        await service.publish(as('teacher'), id, await version(id));
        expect(await service.unpublish(as(role), id)).toEqual({ ok: false, error: 'forbidden' });
      }
    }
    expect((await service.create(as('editor'), input(), { publish: true })) as unknown).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect((await service.create(as('teacher'), input(), { publish: true })).ok).toBe(true);
  });

  it('список и итоги в кабинете — только тем, кто создаёт тесты', async () => {
    const id = await published();
    for (const role of ROLES) {
      const allowed = CREATORS.includes(role);
      expect([role, (await service.teamList(as(role), { page: 1 })) !== null]).toEqual([
        role,
        allowed,
      ]);
      expect([role, (await service.teamGet(as(role), id)) !== null]).toEqual([role, allowed]);
      const place = { kind: 'playlist', id: '0193d6f0-1111-7000-8000-00000000000a' } as const;
      expect([role, (await service.teamAttached(as(role), place)) !== null]).toEqual([
        role,
        allowed,
      ]);
    }
  });

  it('в кабинете у плейлиста — все его тесты, и черновики', async () => {
    const [mine, other] = await db
      .insert(schema.collections)
      .values([
        { kind: 'playlist', slug: 'team-playlist', title: { ru: 'Плейлист' } },
        { kind: 'playlist', slug: 'other-playlist', title: { ru: 'Другой' } },
      ])
      .returning({ id: schema.collections.id });
    const draft = await created({ place: { kind: 'playlist', id: mine!.id } });
    const live = await published({ place: { kind: 'playlist', id: mine!.id } });
    await published({ place: { kind: 'playlist', id: other!.id } });
    await published();
    const found = await service.teamAttached(as('assistant'), {
      kind: 'playlist',
      id: mine!.id,
    });
    expect(found?.items.map((r) => [r.id, r.status, r.questionCount])).toEqual([
      [draft, 'draft', 3],
      [live, 'published', 3],
    ]);
    expect(found?.total).toBe(2);
    const listed = (await service.teamList(as('assistant'), { page: 1 }))?.items ?? [];
    expect(listed.find((r) => r.id === live)?.questionCount).toBe(3);
    expect(await service.teamAttached(as('teacher'), { kind: 'lesson', id: 'nope' })).toEqual({
      items: [],
      total: 0,
    });
  });

  it('удалить черновик может создающий, опубликованный — только teacher', async () => {
    expect(await service.remove(as('assistant'), await created())).toEqual({ ok: true });
    const live = await published();
    expect(await service.remove(as('editor'), live)).toEqual({ ok: false, error: 'forbidden' });
    expect(await service.remove(as('teacher'), live)).toEqual({ ok: true });
  });

  it('поправить текст опубликованного теста может только teacher', async () => {
    const id = await published();
    const fixed = {
      ...asInput((await service.teamGet(as('teacher'), id))!),
      title: 'Урок 1: проверьте себя (исправлено)',
    };
    expect(await service.update(as('editor'), id, fixed)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await service.update(as('teacher'), id, fixed)).toEqual({ ok: true });
    const [entry] = await db
      .select({ before: schema.auditLog.before, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, 'quiz.correct'), eq(schema.auditLog.entityId, id)));
    expect(entry).toEqual({
      before: { title: 'Урок 1: проверьте себя', questions: [], options: [] },
      after: { title: 'Урок 1: проверьте себя (исправлено)', questions: [], options: [] },
    });
  });

  it('член команды без кода из приложения действует как слушатель', () => {
    const user = { userId: 'u', role: 'teacher', mfaSatisfied: false } as const;
    expect(quizActor(user as never)).toEqual({ userId: 'u', role: 'listener' });
  });
});

describe('черновик: проверка полей', () => {
  const q = input().questions;
  const opt = (text: string, correct = false) => ({ text, correct });
  it.each([
    [{ title: ' ' }, { field: 'title', reason: 'empty' }],
    [{ title: 'я'.repeat(201) }, { field: 'title', reason: 'too_long' }],
    [{ intro: 'я'.repeat(2001) }, { field: 'intro', reason: 'too_long' }],
    [{ questions: [] }, { field: 'questions', reason: 'too_few' }],
    [
      { questions: Array.from({ length: 51 }, () => q[2]!) },
      { field: 'questions', reason: 'too_many' },
    ],
    [
      { questions: [q[0]!, { ...q[1]!, text: ' ' }] },
      { field: 'question', question: 1, reason: 'empty' },
    ],
    [
      { questions: [{ ...q[0]!, text: 'я'.repeat(1001) }] },
      { field: 'question', question: 0, reason: 'too_long' },
    ],
    [
      { questions: [{ ...q[0]!, explanation: 'я'.repeat(2001) }] },
      { field: 'explanation', question: 0, reason: 'too_long' },
    ],
    [
      { questions: [{ ...q[0]!, options: [opt('Да', true)] }] },
      { field: 'options', question: 0, reason: 'too_few' },
    ],
    [
      {
        questions: [
          { ...q[0]!, options: Array.from({ length: 7 }, (_, i) => opt(`В${i}`, i === 0)) },
        ],
      },
      { field: 'options', question: 0, reason: 'too_many' },
    ],
    [
      { questions: [{ ...q[0]!, options: [opt('Да', true), opt(' да')] }] },
      { field: 'options', question: 0, option: 1, reason: 'duplicate' },
    ],
    [
      { questions: [q[0]!, { ...q[1]!, options: [opt('Да'), opt('Нет')] }] },
      { field: 'options', question: 1, reason: 'no_correct' },
    ],
    [
      { questions: [{ ...q[0]!, options: [opt('Да', true), opt('')] }] },
      { field: 'option', question: 0, option: 1, reason: 'empty' },
    ],
    [
      { questions: [{ ...q[0]!, options: [opt('Да', true), opt('я'.repeat(301))] }] },
      { field: 'option', question: 0, option: 1, reason: 'too_long' },
    ],
    [
      { place: { kind: 'playlist' as const, id: '0193d6f0-1111-7000-8000-00000000000a' } },
      { field: 'place', reason: 'not_found' },
    ],
  ])('%j → %j', async (over, expected) => {
    expect(await service.create(as('teacher'), input(over), { publish: false })).toEqual({
      ok: false,
      error: 'invalid',
      ...expected,
    });
  });

  it('тексты очищаются; пустое вступление и пояснение — нет', async () => {
    const id = await created({
      title: '  Тест\nпо уроку ',
      intro: '   ',
      questions: [{ ...input().questions[2]!, text: ' Месяц\r\nпоста? ', explanation: ' ' }],
    });
    const quiz = await service.teamGet(as('teacher'), id);
    expect(quiz?.title).toBe('Тест по уроку');
    expect(quiz?.intro).toBeNull();
    expect(quiz?.questions[0]?.text).toBe('Месяц\nпоста?');
    expect(quiz?.questions[0]?.explanation).toBeNull();
  });

  it('черновик правится целиком', async () => {
    const id = await created();
    const shorter = input({ questions: [input().questions[2]!] });
    expect(await service.update(as('assistant'), id, shorter)).toEqual({ ok: true });
    const quiz = await service.teamGet(as('teacher'), id);
    expect(quiz?.questions.map((x) => x.text)).toEqual(['Месяц поста?']);
  });

  it('у опубликованного меняются только тексты; устройство теста — нет', async () => {
    const id = await published();
    const base = asInput((await service.teamGet(as('teacher'), id))!);
    const texts: QuizInput = {
      ...base,
      title: 'Новое название',
      intro: null,
      questions: base.questions.map((x, i) => ({
        ...x,
        text: `${x.text} (уточнено)`,
        explanation: i === 2 ? 'Новое пояснение' : x.explanation,
        options: x.options.map((o) => ({ ...o, text: `${o.text}.` })),
      })),
    };
    expect(await service.update(as('teacher'), id, texts)).toEqual({ ok: true });
    const quiz = await service.teamGet(as('teacher'), id);
    expect(quiz?.title).toBe('Новое название');
    expect(quiz?.questions[2]?.explanation).toBe('Новое пояснение');
    expect(quiz?.questions[0]?.options.map((o) => [o.text, o.correct])).toEqual([
      ['Три.', false],
      ['Пять.', true],
      ['Семь.', false],
    ]);

    for (const changed of [
      { ...base, questions: base.questions.slice(0, 2) },
      {
        ...base,
        questions: [
          { ...base.questions[0]!, options: base.questions[0]!.options.slice(0, 2) },
          ...base.questions.slice(1),
        ],
      },
      {
        ...base,
        questions: [
          {
            ...base.questions[0]!,
            options: base.questions[0]!.options.map((o) => ({ ...o, correct: !o.correct })),
          },
          ...base.questions.slice(1),
        ],
      },
    ]) {
      expect(await service.update(as('teacher'), id, changed)).toEqual({
        ok: false,
        error: 'structure_locked',
      });
    }
  });

  it('исправление текстов — по id: можно поменять тексты местами, верные ответы не сдвигаются', async () => {
    const id = await published();
    const quiz = (await service.teamGet(as('teacher'), id))!;
    const form = asInput(quiz);
    const [three, five, seven] = form.questions[0]!.options;
    // «Три» и «Семь» меняются текстами: оба неверные, база не должна споткнуться о совпадение
    form.questions[0]!.options = [{ ...three!, text: 'Семь' }, five!, { ...seven!, text: 'Три' }];
    expect(await service.update(as('teacher'), id, form)).toEqual({ ok: true });
    const after = (await service.teamGet(as('teacher'), id))!;
    expect(after.questions[0]!.options.map((o) => [o.id, o.text, o.correct])).toEqual([
      [three!.id, 'Семь', false],
      [five!.id, 'Пять', true],
      [seven!.id, 'Три', false],
    ]);
    // в журнале — что было и что стало
    const [entry] = await db
      .select({ before: schema.auditLog.before, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, 'quiz.correct'), eq(schema.auditLog.entityId, id)));
    expect(entry?.before).toEqual({
      questions: [],
      options: [
        { id: three!.id, text: 'Три', correct: false },
        { id: seven!.id, text: 'Семь', correct: false },
      ],
    });
    expect(entry?.after).toEqual({
      questions: [],
      options: [
        { id: three!.id, text: 'Семь', correct: false },
        { id: seven!.id, text: 'Три', correct: false },
      ],
    });
  });

  it('исправление по устаревшей форме или без id не проходит', async () => {
    // два вопроса одного устройства: два варианта, верный первый
    const same = (text: string, a: string, b: string) => ({
      text,
      explanation: null,
      options: [
        { text: a, correct: true },
        { text: b, correct: false },
      ],
    });
    const id = await published({
      questions: [
        same('Месяц поста?', 'Рамадан', 'Шаабан'),
        same('Ночь могущества?', 'Кадр', 'Бараат'),
      ],
    });
    const form = asInput((await service.teamGet(as('teacher'), id))!);
    // вопросы переставлены: устройство то же, но id не на своих местах
    const swapped = { ...form, questions: [form.questions[1]!, form.questions[0]!] };
    expect(await service.update(as('teacher'), id, swapped)).toEqual({
      ok: false,
      error: 'changed',
    });
    // форма без id (открыта, пока тест был черновиком) — тоже
    const stale: QuizInput = {
      ...form,
      questions: form.questions.map((q) => ({
        text: q.text,
        explanation: q.explanation,
        options: q.options.map((o) => ({ text: o.text, correct: o.correct })),
      })),
    };
    expect(await service.update(as('teacher'), id, stale)).toEqual({
      ok: false,
      error: 'changed',
    });
    const quiz = await service.teamGet(as('teacher'), id);
    expect(quiz?.questions.map((q) => q.text)).toEqual(['Месяц поста?', 'Ночь могущества?']);
  });

  it('совпадение вариантов проверяется так же, как в базе', async () => {
    const tricky = input({
      questions: [
        {
          text: 'Где жил автор?',
          explanation: null,
          options: [
            { text: 'İstanbul', correct: true },
            { text: 'istanbul', correct: false },
          ],
        },
      ],
    });
    expect(await service.create(as('teacher'), tricky, { publish: false })).toEqual({
      ok: false,
      error: 'invalid',
      field: 'options',
      question: 0,
      option: 1,
      reason: 'duplicate',
    });
  });

  it('снять с публикации можно, пока тест не проходили', async () => {
    const empty = await published();
    expect(await service.unpublish(as('teacher'), empty)).toEqual({ ok: true });
    const id = await published();
    expect((await service.submit(as('listener'), id, await answers(id, RIGHT))).ok).toBe(true);
    expect(await service.unpublish(as('teacher'), id)).toEqual({
      ok: false,
      error: 'has_attempts',
    });
  });
});

describe('прохождение', () => {
  it('верные ответы и пояснения до сдачи не уходят никому', async () => {
    const id = await published();
    for (const actor of [null, as('listener'), as('teacher')]) {
      const quiz = await service.forTaking(actor, id);
      const text = JSON.stringify(quiz);
      expect(text).not.toContain('correct');
      expect(text).not.toContain(EXPLAIN);
      // где верных несколько, об этом сказано: «выберите все верные»
      expect(quiz?.questions.map((x) => x.multiple)).toEqual([false, true, false]);
    }
  });

  it('гость и человек без подтверждённой почты видят вопросы, но не сдают', async () => {
    const id = await published();
    expect((await service.forTaking(null, id))?.canTake).toBe('sign_in');
    expect((await service.forTaking(unverified, id))?.canTake).toBe('verify_email');
    expect((await service.forTaking(as('listener'), id))?.canTake).toBe('ok');
    const picks = await answers(id, RIGHT);
    expect(await service.submit(null, id, picks)).toEqual({ ok: false, error: 'forbidden' });
    expect(await service.submit(unverified, id, picks)).toEqual({
      ok: false,
      error: 'verify_email',
    });
  });

  it('проверяет сервер: верно — только ровно все верные варианты', async () => {
    const id = await published();
    const r = await service.submit(
      as('listener'),
      id,
      await answers(id, [['Пять'], ['Утренняя'], ['Рамадан']]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([r.result.score, r.result.total]).toEqual([2, 3]);
    expect(r.result.questions.map((x) => x.right)).toEqual([true, false, true]);
    // после сдачи — верные варианты и пояснения
    expect(r.result.questions[0]?.explanation).toBe(EXPLAIN);
    const second = r.result.questions[1]!;
    expect(second.correctIds.map((o) => second.options.find((x) => x.id === o)?.text)).toEqual([
      'Утренняя',
      'Вечерняя',
    ]);
    const stored = await db
      .select({ score: schema.quizAttempts.score, total: schema.quizAttempts.total })
      .from(schema.quizAttempts)
      .where(eq(schema.quizAttempts.quizId, id));
    expect(stored).toEqual([{ score: 2, total: 3 }]);
  });

  it('ответы: на все вопросы, варианты своего вопроса, в обычном вопросе — один', async () => {
    const id = await published();
    const right = await answers(id, RIGHT);
    const other = await answers(await published(), RIGHT);
    for (const [picks, error] of [
      [right.slice(0, 2), 'incomplete'],
      [[...right, right[0]!], 'bad_answer'],
      [[right[0]!, right[1]!, { ...right[2]!, optionIds: [] }], 'incomplete'],
      [
        [
          { ...right[0]!, optionIds: [...right[0]!.optionIds, right[0]!.optionIds[0]!] },
          right[1]!,
          right[2]!,
        ],
        'bad_answer',
      ],
      [
        [{ ...right[0]!, optionIds: right[1]!.optionIds.slice(0, 1) }, right[1]!, right[2]!],
        'bad_answer',
      ],
      [[other[0]!, right[1]!, right[2]!], 'bad_answer'],
      [
        [
          {
            ...right[0]!,
            optionIds: [...right[0]!.optionIds, ...(await answers(id, [['Три']]))[0]!.optionIds],
          },
          right[1]!,
          right[2]!,
        ],
        'bad_answer',
      ],
    ] as const) {
      expect(await service.submit(as('listener'), id, picks)).toEqual({ ok: false, error });
    }
  });

  it('черновик не пройти; выключенный модуль — тестов нет', async () => {
    const draft = await created();
    expect(await service.forTaking(as('listener'), draft)).toBeNull();
    expect(await service.submit(as('listener'), draft, [])).toEqual({
      ok: false,
      error: 'not_found',
    });
    const id = await published();
    await db.insert(schema.featureFlags).values({ key: 'quizzes', enabled: false });
    expect(await service.forTaking(as('listener'), id)).toBeNull();
    expect(await service.cards(null, [id])).toEqual([]);
    expect(await service.submit(as('listener'), id, [])).toEqual({
      ok: false,
      error: 'module_off',
    });
    expect(await service.teamGet(as('teacher'), id)).not.toBeNull();
  });

  it('частые попытки — пауза', async () => {
    const id = await published();
    const picks = await answers(id, RIGHT);
    for (let i = 0; i < QUIZ_SUBMIT_LIMIT.max; i++) {
      expect((await service.submit(as('listener'), id, picks)).ok).toBe(true);
    }
    expect(await service.submit(as('listener'), id, picks)).toMatchObject({
      ok: false,
      error: 'too_many',
    });
    clock = new Date(clock.getTime() + QUIZ_SUBMIT_LIMIT.windowMs + 1);
    expect((await service.submit(as('listener'), id, picks)).ok).toBe(true);
  });
});

describe('публикуется то, что видел преподаватель', () => {
  it('черновик изменили после того, как его открыли, — публикация не проходит', async () => {
    const id = await created({}, 'assistant');
    const seen = await version(id);
    await new Promise((r) => setTimeout(r, 5));
    const wrong = input();
    wrong.questions[0]!.options = wrong.questions[0]!.options.map((o) => ({
      ...o,
      correct: o.text === 'Три',
    }));
    expect(await service.update(as('assistant'), id, wrong)).toEqual({ ok: true });
    expect(await service.publish(as('teacher'), id, seen)).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await service.teamGet(as('teacher'), id))?.status).toBe('draft');
  });

  it('сохранить и опубликовать — одним действием; без права публиковать черновик не меняется', async () => {
    const id = await created({}, 'assistant');
    const next = input({ title: 'Новое название' });
    expect(await service.update(as('teacher'), id, next, { publish: true })).toEqual({ ok: true });
    const quiz = await service.teamGet(as('teacher'), id);
    expect([quiz?.status, quiz?.title]).toEqual(['published', 'Новое название']);

    const other = await created({}, 'assistant');
    expect(
      await service.update(as('editor'), other, input({ title: 'Ещё' }), { publish: true }),
    ).toEqual({ ok: false, error: 'forbidden' });
    expect((await service.teamGet(as('teacher'), other))?.title).toBe(input().title);
  });
});

describe('мои тесты и повторение', () => {
  it('id в другом регистре — та же попытка и тот же план повторения', async () => {
    const id = await published();
    const r = await service.submit(as('listener'), id.toUpperCase(), await answers(id, RIGHT));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.result.review.dueOn).toBe(addDays(dateIn(ZONE, new Date()), 1));
  });

  it('лучший результат и повторение через 1, 7 и 30 дней', async () => {
    const id = await published();
    const start = clock;
    await service.submit(
      as('listener'),
      id,
      await answers(id, [['Три'], ['Утренняя'], ['Шаабан']]),
    );
    // повтор в тот же день срок не сдвигает
    await service.submit(as('listener'), id, await answers(id, RIGHT));
    let [mine] = await service.mine(as('listener'));
    expect(mine?.id).toBe(id);
    expect(mine?.questionCount).toBe(3);
    expect(mine?.mine?.best).toEqual({ score: 3, total: 3 });
    expect(mine?.mine?.attempts).toBe(2);
    expect(mine?.mine?.review.done).toBe(1);
    // срок — следующий календарный день по времени сайта, с его начала
    const dueOn = addDays(dateIn(ZONE, start), 1);
    expect(mine?.mine?.review.dueOn).toBe(dueOn);
    expect(mine?.mine?.review.due?.toISOString()).toBe(dayStart(ZONE, dueOn).toISOString());
    expect(mine?.mine?.due).toBe(false);

    clock = new Date(dayStart(ZONE, dueOn).getTime() + 60_000);
    [mine] = await service.mine(as('listener'));
    expect(mine?.mine?.due).toBe(true);
  });

  it('чужие попытки не видны; карточка без попыток — без «моих» данных', async () => {
    const id = await published();
    await service.submit(as('listener'), id, await answers(id, RIGHT));
    expect(await service.mine(second)).toEqual([]);
    const [card] = await service.cards(second, [id]);
    expect(card?.mine).toBeNull();
    expect(card?.questionCount).toBe(3);
    expect((await service.cards(as('listener'), [id]))[0]?.mine?.attempts).toBe(1);
  });
});

describe('итоги для команды', () => {
  it('только общие числа: попытки, люди, средний результат, доля верных по вопросам', async () => {
    const id = await published();
    await service.submit(as('listener'), id, await answers(id, RIGHT));
    await service.submit(
      as('listener'),
      id,
      await answers(id, [['Три'], ['Утренняя'], ['Рамадан']]),
    );
    await service.submit(second, id, await answers(id, [['Пять'], ['Утренняя'], ['Шаабан']]));
    const quiz = await service.teamGet(as('teacher'), id);
    // 5 верных из 9 — 55,6% → 56; по вопросам 2 из 3 → 67, 1 из 3 → 33
    expect(quiz?.stats).toEqual({ attempts: 3, people: 2, averagePct: 56 });
    expect(quiz?.questions.map((x) => x.rightPct)).toEqual([67, 33, 67]);
    const text = JSON.stringify(quiz);
    for (const who of [as('listener'), second]) expect(text).not.toContain(who.userId);
  });

  it('сбой базы не уносит в журнал параметры запроса', async () => {
    const broken = createQuizzes({
      db: new Proxy(db, {
        get(target, key, receiver) {
          if (key === 'transaction' || key === 'select' || key === 'execute') {
            return () => {
              throw new Error(`query failed params: ${as('listener').userId}`);
            };
          }
          return Reflect.get(target, key, receiver);
        },
      }),
    });
    const caught = await broken.mine(as('listener')).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ServiceFailure);
    expect(inspect(caught)).not.toContain(as('listener').userId);
  });

  it('действия команды — в журнале; попытки — нет', async () => {
    const id = await published();
    await service.submit(as('listener'), id, await answers(id, RIGHT));
    const log = await db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, id));
    expect(log.map((l) => l.action).toSorted()).toEqual(['quiz.create', 'quiz.publish']);
  });
});

describe('повтор и чужая правка (ADR 0022)', () => {
  const key = randomUUID();

  it('повтор с тем же ключом не создаёт второй тест; другой текст — «уже сохранён»', async () => {
    const first = await service.create(as('teacher'), input(), { publish: true, key });
    expect(first).toEqual({ ok: true, id: key });
    expect(await service.create(as('teacher'), input(), { publish: true, key })).toEqual(first);
    expect(
      await service.create(as('teacher'), input({ title: 'Другой' }), { publish: true, key }),
    ).toEqual({ ok: false, error: 'already_saved', id: key, published: true, same: false });
    expect(await service.create(as('teacher'), input(), { publish: false, key })).toMatchObject({
      published: true,
      same: true,
    });
    expect(await service.create(as('editor'), input(), { publish: false, key })).toEqual({
      ok: false,
      error: 'key_taken',
    });
  });

  it('чужую правку форма не затирает; повтор своей — не ошибка', async () => {
    const id = await created();
    const seen = await version(id);
    const mine = input({ title: 'Моя правка' });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(await service.update(as('teacher'), id, input({ title: 'Чужая' }), { seen })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await service.teamGet(as('teacher'), id))!.title).toBe('Моя правка');
  });
});
