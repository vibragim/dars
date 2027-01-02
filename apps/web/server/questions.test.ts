import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, schema, type Database } from '@it/db';
import { ROLES, type Role } from '@it/shared';
import { startTestDb } from '../test/db';
import {
  authorLookup,
  authorPrivateKey,
  authorPublicKey,
  generateAuthorKeys,
  openAuthor,
} from './question-crypto';
import {
  ASK_LIMIT,
  createQuestions,
  questionActor,
  QuestionsFailure,
  type QuestionActor,
  type Questions,
} from './questions';

/**
 * Вопросы преподавателю (ADR 0018). Главное правило — автор скрыт от всех:
 * ни один ответ сервиса и ни одна запись журнала не содержат id автора, его
 * почту, метку «Мои вопросы» или конверт. Права — по матрице:
 * question.ask — вошедшим, question.moderate — teacher и moderator,
 * question.answer — только teacher.
 */

const SECRET = 's'.repeat(48);
const HOUR = 3_600_000;
const keys = generateAuthorKeys();
const PRIVATE = authorPrivateKey(keys.privateKey);

let db: Database;
let stop: () => Promise<void>;
let url: string;
let clock: Date;
let service: Questions;
const people = new Map<Role, QuestionActor & { email: string }>();
let n = 0;

const SIGNED_IN = ['teacher', 'admin', 'editor', 'moderator', 'assistant', 'listener'] as const;
const MODERATORS: Role[] = ['teacher', 'moderator'];
const ANSWERERS: Role[] = ['teacher'];
const as = (role: Role): QuestionActor => {
  const p = people.get(role);
  return p ? { userId: p.userId, role } : { userId: '00000000-0000-4000-8000-000000000000', role };
};

async function person(role: Exclude<Role, 'guest'>, opts: { verified?: boolean } = {}) {
  n += 1;
  const email = `person${n}@example.test`;
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  await db.insert(schema.authIdentities).values({
    userId: u!.id,
    provider: 'email',
    subject: email,
    email,
    emailVerifiedAt: opts.verified === false ? null : new Date(),
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
  });
  return { userId: u!.id, role, email };
}

const question = (i = 0) => `Можно ли читать Коран с телефона без омовения? Вариант ${i}`;

async function askAs(actor: QuestionActor, text = question(), notify = true) {
  const r = await service.ask(actor, text, { notify });
  if (!r.ok) throw new Error(`ask failed: ${r.error}`);
  return r.id;
}

beforeAll(async () => {
  ({ db, stop, url } = await startTestDb());
  for (const role of SIGNED_IN) people.set(role, await person(role));
});
afterAll(async () => stop?.());

beforeEach(async () => {
  // на два часа впереди базы: вопросы, заданные в тесте, уже видны команде (их час прошёл)
  clock = new Date(Date.now() + 2 * HOUR);
  // каждый тест — с чистого листа: свой ограничитель частоты и пустые вопросы
  service = createQuestions({
    db,
    authSecret: SECRET,
    publicKey: authorPublicKey(keys.publicKey),
    now: () => clock,
  });
  await db.execute(sql`DELETE FROM question_notifications`);
  await db.execute(sql`DELETE FROM question_author_links`);
  await db.execute(sql`DELETE FROM questions`);
  await db.execute(sql`DELETE FROM answers`);
  await db.execute(sql`DELETE FROM question_topics`);
  await db.execute(sql`DELETE FROM site_settings WHERE key = 'questions.intake'`);
  await db.execute(sql`DELETE FROM feature_flags WHERE key = 'questions'`);
});

describe('права по матрице', () => {
  it('задать вопрос может любой вошедший; гость — нет', async () => {
    for (const role of SIGNED_IN) {
      const r = await service.ask(as(role), question(), { notify: false });
      expect([role, r.ok]).toEqual([role, true]);
    }
    expect(await service.ask(as('guest'), question(), { notify: false })).toEqual({
      ok: false,
      error: 'forbidden',
    });
  });

  it('входящие, отклонение и приём вопросов — teacher и moderator', async () => {
    const id = await askAs(as('listener'));
    for (const role of ROLES) {
      const allowed = MODERATORS.includes(role);
      expect([role, (await service.inbox(as(role), { status: 'new' })).ok]).toEqual([
        role,
        allowed,
      ]);
      expect([role, (await service.question(as(role), id)).ok]).toEqual([role, allowed]);
      const intake = await service.setIntake(as(role), { open: true, until: null });
      expect([role, intake.ok]).toEqual([role, allowed]);
      expect([role, await service.waitingCount(as(role))]).toEqual([role, allowed ? 1 : 0]);
    }
    for (const role of ROLES.filter((r) => !MODERATORS.includes(r))) {
      expect(await service.setStatus(as(role), id, 'rejected')).toEqual({
        ok: false,
        error: 'forbidden',
      });
    }
    expect(await service.setStatus(as('moderator'), id, 'rejected')).toEqual({ ok: true });
    expect(await service.setStatus(as('teacher'), id, 'new')).toEqual({ ok: true });
  });

  it('отвечать, связывать, править ответы и темы — только teacher', async () => {
    const id = await askAs(as('listener'));
    for (const role of ROLES.filter((r) => !ANSWERERS.includes(r))) {
      const actor = as(role);
      const denied = { ok: false, error: 'forbidden' };
      expect(await service.answer(actor, id, { visibility: 'public', body: 'Ответ.' })).toEqual(
        denied,
      );
      expect(await service.link(actor, id, 1)).toEqual(denied);
      expect(await service.unlink(actor, id)).toEqual(denied);
      expect(await service.createTopic(actor, 'Намаз')).toEqual(denied);
      expect(await service.getAnswer(actor, id)).toEqual(denied);
      expect(await service.updateAnswer(actor, id, { body: 'x' })).toEqual(denied);
      expect(await service.renameTopic(actor, id, 'x')).toEqual(denied);
      expect(await service.deleteTopic(actor, id)).toEqual(denied);
    }
    const r = await service.answer(as('teacher'), id, { visibility: 'public', body: 'Ответ.' });
    expect(r.ok).toBe(true);
  });

  it('член команды без кода из приложения действует как слушатель', () => {
    const user = { sessionId: 's', userId: 'u', expiresAt: new Date() };
    expect(questionActor({ ...user, role: 'teacher', mfaSatisfied: false }).role).toBe('listener');
    expect(questionActor({ ...user, role: 'moderator', mfaSatisfied: true }).role).toBe(
      'moderator',
    );
  });
});

describe('приём вопроса', () => {
  it('текст очищается и проверяется по длине', async () => {
    const listener = as('listener');
    expect(await service.ask(listener, '  Коротко?\n\n\n  ', { notify: false })).toEqual({
      ok: false,
      error: 'too_short',
    });
    expect(await service.ask(listener, 'я'.repeat(2001), { notify: false })).toEqual({
      ok: false,
      error: 'too_long',
    });
    const id = await askAs(listener, `  Первая строка вопроса\r\n\r\n\r\nвторая\u202e  `);
    const [row] = await db.select().from(schema.questions).where(eq(schema.questions.id, id));
    expect(row!.body).toBe('Первая строка вопроса\n\nвторая');
  });

  it('без подтверждённой почты вопрос не принимается', async () => {
    const unverified = await person('listener', { verified: false });
    expect(await service.ask(unverified, question(), { notify: true })).toEqual({
      ok: false,
      error: 'unverified',
    });
    const blocked = await person('listener');
    await db
      .update(schema.users)
      .set({ status: 'blocked' })
      .where(eq(schema.users.id, blocked.userId));
    expect((await service.ask(blocked, question(), { notify: true })).ok).toBe(false);
    // форму вопроса страница показывает только тем, кто может спросить
    expect(await service.canAsk(unverified)).toBe(false);
    expect(await service.canAsk(blocked)).toBe(false);
    expect(await service.canAsk(as('listener'))).toBe(true);
    expect(await service.canAsk(as('guest'))).toBe(false);
  });

  it('модуль выключен, ключ не настроен, приём закрыт — понятная причина', async () => {
    await db.insert(schema.featureFlags).values({ key: 'questions', enabled: false });
    expect((await service.ask(as('listener'), question(), { notify: true })).ok).toBe(false);
    expect(await service.ask(as('listener'), question(), { notify: true })).toMatchObject({
      error: 'module_off',
    });
    await db.delete(schema.featureFlags).where(eq(schema.featureFlags.key, 'questions'));

    const unconfigured = createQuestions({ db, authSecret: SECRET, publicKey: null });
    expect(await unconfigured.intake()).toMatchObject({ configured: false, open: true });
    expect(await unconfigured.ask(as('listener'), question(), { notify: false })).toMatchObject({
      error: 'not_configured',
    });

    await service.setIntake(as('teacher'), { open: false, until: null });
    expect(await service.intake()).toEqual({
      module: true,
      open: false,
      until: null,
      configured: true,
    });
    expect(await service.ask(as('listener'), question(), { notify: false })).toMatchObject({
      error: 'closed',
    });
  });

  it('«закрыт до даты» открывается сам с этой даты по времени сайта (Москва)', async () => {
    // часы свои: с настоящими даты ниже однажды оказались бы в прошлом
    clock = new Date('2026-12-24T10:00:00Z');
    expect(await service.setIntake(as('teacher'), { open: false, until: '2026-12-24' })).toEqual({
      ok: false,
      error: 'bad_date',
    });
    expect(await service.setIntake(as('teacher'), { open: false, until: '2028-01-01' })).toEqual({
      ok: false,
      error: 'bad_date',
    });
    expect(await service.setIntake(as('teacher'), { open: false, until: '2027-01-10' })).toEqual({
      ok: true,
    });
    expect(await service.intake()).toMatchObject({ open: false, until: '2027-01-10' });
    clock = new Date('2027-01-09T20:59:00Z'); // 23:59 в Москве
    expect((await service.intake()).open).toBe(false);
    clock = new Date('2027-01-09T21:00:00Z'); // полночь 10 января в Москве
    expect(await service.intake()).toMatchObject({ open: true, until: null });
    expect((await service.ask(as('listener'), question(), { notify: false })).ok).toBe(true);
  });

  it('не больше трёх вопросов за 10 минут от одного автора; другим это не мешает', async () => {
    const a = await person('listener');
    for (let i = 0; i < ASK_LIMIT.max; i++) await askAs(a, question(i));
    const fourth = await service.ask(a, question(9), { notify: true });
    expect(fourth).toMatchObject({ ok: false, error: 'too_many' });
    expect((fourth as { retryAfterSec: number }).retryAfterSec).toBeGreaterThan(0);
    expect((await service.ask(await person('listener'), question(), { notify: true })).ok).toBe(
      true,
    );
    clock = new Date(clock.getTime() + ASK_LIMIT.windowMs);
    expect((await service.ask(a, question(9), { notify: true })).ok).toBe(true);
  });

  it('неудачная попытка не тратит лимит', async () => {
    const a = await person('listener');
    for (let i = 0; i < 5; i++) await service.ask(a, 'коротко', { notify: true });
    for (let i = 0; i < ASK_LIMIT.max; i++) await askAs(a, question(i));
  });
});

describe('автор скрыт', () => {
  it('в вопросе нет id автора; открыть конверт может только закрытый ключ', async () => {
    const author = await person('listener');
    const id = await askAs(author);
    const [row] = await db.select().from(schema.questions).where(eq(schema.questions.id, id));
    expect(JSON.stringify(row)).not.toContain(author.userId);
    expect(row!.authorLookup).toBe(authorLookup(SECRET, author.userId));
    expect(row!.createdAt.getUTCMinutes()).toBe(0);
    const [link] = await db
      .select()
      .from(schema.questionAuthorLinks)
      .where(eq(schema.questionAuthorLinks.questionId, id));
    expect(link!.sealed).not.toContain(author.userId);
    expect(openAuthor(PRIVATE, link!.sealed, id)).toBe(author.userId);
  });

  it('«не сообщать об ответе» — конверта нет вовсе', async () => {
    const id = await askAs(as('listener'), question(), false);
    const links = await db
      .select()
      .from(schema.questionAuthorLinks)
      .where(eq(schema.questionAuthorLinks.questionId, id));
    expect(links).toEqual([]);
  });

  it('вопрос не попадает в журнал действий', async () => {
    const author = await person('listener');
    const id = await askAs(author);
    await service.withdraw(author, await askAs(author, question(1)));
    const rows = await db.execute<{ n: string }>(sql`
      SELECT count(*) AS n FROM audit_log
      WHERE actor_id = ${author.userId} OR entity_id = ${id} OR after::text LIKE ${`%${id}%`}`);
    expect(Number(rows.rows[0]!.n)).toBe(0);
  });

  it('ни один ответ кабинета ни одной роли не содержит автора, его почту, метку или конверт', async () => {
    const author = await person('listener');
    const ids = [await askAs(author, question(1)), await askAs(author, question(2))];
    const topic = await service.createTopic(as('teacher'), 'Омовение');
    const pub = await service.answer(as('teacher'), ids[0]!, {
      visibility: 'public',
      body: 'Публичный ответ.',
      topicId: topic.ok ? topic.id : null,
    });
    const priv = await service.answer(as('teacher'), ids[1]!, {
      visibility: 'private',
      body: 'Личный ответ.',
    });
    const [link] = await db.select().from(schema.questionAuthorLinks).limit(1);
    const secrets = [
      author.userId,
      author.email,
      authorLookup(SECRET, author.userId),
      link!.sealed,
    ];
    const outputs: unknown[] = [];
    for (const role of ROLES) {
      const actor = as(role);
      for (const status of ['new', 'answered', 'rejected'] as const) {
        outputs.push(await service.inbox(actor, { status }));
      }
      for (const id of ids) outputs.push(await service.question(actor, id));
      if (pub.ok) outputs.push(await service.getAnswer(actor, pub.answerId));
      if (priv.ok) outputs.push(await service.getAnswer(actor, priv.answerId));
      outputs.push(await service.mine(actor));
    }
    outputs.push(await service.publicList());
    outputs.push(await service.publicAnswer(pub.ok ? pub.number! : 0));
    outputs.push(await service.similar(question(1)));
    outputs.push(await service.topics());
    const text = JSON.stringify(outputs);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });

  it('при сбое базы в ошибке нет ни текста вопроса, ни метки, ни конверта', async () => {
    const text = question(7);
    const lookup = authorLookup(SECRET, as('listener').userId);
    // drizzle пишет в текст ошибки весь запрос с параметрами; Next печатает её в журнал
    await db.execute(sql`ALTER TABLE questions ADD CONSTRAINT test_broken CHECK (false) NOT VALID`);
    const failed = await service
      .ask(as('listener'), text, { notify: true })
      .catch((error: unknown) => error)
      .finally(() => db.execute(sql`ALTER TABLE questions DROP CONSTRAINT test_broken`));
    expect(failed).toBeInstanceOf(QuestionsFailure);
    expect(failed).toMatchObject({ operation: 'ask', code: '23514' });
    const printed = `${inspect(failed, { depth: 10 })} ${(failed as Error).stack}`;
    for (const secret of [text, lookup, 'q1.']) expect(printed).not.toContain(secret);

    // «Мои вопросы» ищутся по метке — и она не попадает в ошибку
    await db.execute(sql`ALTER TABLE questions RENAME TO questions_hidden`);
    const missing = await service
      .mine(as('listener'))
      .catch((error: unknown) => error)
      .finally(() => db.execute(sql`ALTER TABLE questions_hidden RENAME TO questions`));
    expect(missing).toMatchObject({ operation: 'mine', code: '42P01' });
    expect(`${inspect(missing, { depth: 10 })} ${(missing as Error).stack}`).not.toContain(lookup);
  });

  it('в журнал процесса не пишется ничего об авторе и тексте вопроса', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    try {
      const author = await person('listener');
      const id = await askAs(author, question(7));
      await service.answer(as('teacher'), id, { visibility: 'private', body: 'Ответ лично.' });
      await service.mine(author);
      const logged = JSON.stringify(spies.map((s) => s.mock.calls));
      for (const secret of [author.userId, author.email, question(7), id]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('входящие', () => {
  it('вопрос виден команде, когда закончился его час: по входящим точное время не узнать', async () => {
    const asked = new Date();
    const id = await askAs(as('listener'));
    // тот же час: ни во входящих, ни в счётчике, ни по прямому адресу
    clock = asked;
    expect(await service.inbox(as('teacher'), { status: 'new' })).toMatchObject({
      items: [],
      counts: { new: 0 },
    });
    expect(await service.waitingCount(as('teacher'))).toBe(0);
    expect(await service.question(as('teacher'), id)).toEqual({ ok: false, error: 'not_found' });
    // автор свой вопрос видит сразу
    expect((await service.mine(as('listener'))).map((q) => q.id)).toEqual([id]);

    // следующий час
    clock = new Date(asked.getTime() + 2 * HOUR);
    const later = await service.inbox(as('teacher'), { status: 'new' });
    expect(later.ok && later.items.map((q) => q.id)).toEqual([id]);
    expect(await service.waitingCount(as('teacher'))).toBe(1);
    expect((await service.question(as('teacher'), id)).ok).toBe(true);
  });
  it('поиск: слова вопроса и ответа, номер ответа; знаки % и _ — буквально', async () => {
    const wudu = await askAs(as('listener'), 'Как совершать омовение зимой на улице?');
    const fast = await askAs(as('teacher'), 'Можно ли полоскать рот во время поста?');
    await askAs(as('editor'), 'Сколько ракаатов в утренней молитве?');
    const find = async (status: 'new' | 'answered', query: string) => {
      const r = await service.inbox(as('teacher'), { status, query });
      if (!r.ok) throw new Error(r.error);
      return { ids: r.items.map((i) => i.id), total: r.total, counts: r.counts };
    };
    expect(await find('new', 'ОМОВЕНИЕ зим')).toEqual({
      ids: [wudu],
      total: 1,
      // числа на вкладках — всех вопросов, а не найденных
      counts: { new: 3, answered: 0, rejected: 0 },
    });
    expect((await find('new', '%')).ids).toEqual([]);
    expect((await find('new', 'а%о')).ids).toEqual([]);
    expect((await find('new', '  ')).total).toBe(3);

    const answered = await service.answer(as('teacher'), fast, {
      visibility: 'public',
      body: 'Да, если не глотать воду.',
    });
    expect(answered.ok).toBe(true);
    const item = await service.question(as('teacher'), fast);
    const number = item.ok ? item.answer!.number! : 0;
    expect((await find('answered', 'глотать')).ids).toEqual([fast]);
    expect((await find('answered', String(number))).ids).toEqual([fast]);
    expect((await find('answered', `№ ${number}`)).ids).toEqual([fast]);
    expect((await find('answered', `№ ${number + 1}`)).ids).toEqual([]);
    expect((await find('new', 'глотать')).ids).toEqual([]);
    // без права разбирать вопросы поиск тоже закрыт
    expect(await service.inbox(as('listener'), { status: 'new', query: 'а' })).toEqual({
      ok: false,
      error: 'forbidden',
    });
  });

  it('пока час вопроса не закончился, команда ничего не может с ним сделать: для неё его нет', async () => {
    const asked = new Date();
    const fresh = await askAs(as('listener'), question(1));
    const other = await askAs(as('listener'), question(2));
    const t = as('teacher');
    const pub = await service.answer(t, other, { visibility: 'public', body: 'Ответ с номером.' });
    if (!pub.ok) throw new Error(pub.error);

    clock = asked;
    expect(await service.setStatus(as('moderator'), fresh, 'rejected')).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(
      await service.answer(t, fresh, { visibility: 'private', body: 'Ответ до конца часа.' }),
    ).toEqual({ ok: false, error: 'not_found' });
    expect(await service.link(t, fresh, pub.number!)).toEqual({ ok: false, error: 'not_found' });
    const status = async () =>
      (
        await db
          .select({ status: schema.questions.status })
          .from(schema.questions)
          .where(eq(schema.questions.id, fresh))
      )[0]?.status;
    expect(await status()).toBe('new');

    // связали, когда час прошёл; отвязать «в тот же час» тоже нельзя
    clock = new Date(asked.getTime() + 2 * HOUR);
    expect(await service.link(t, fresh, pub.number!)).toEqual({ ok: true });
    clock = asked;
    expect(await service.unlink(t, fresh)).toEqual({ ok: false, error: 'not_found' });
    expect(await status()).toBe('answered');
  });

  it('час считается по UTC, какой бы часовой пояс ни стоял у соединения с базой', async () => {
    // Индия, UTC+5:30: усечение до часа по поясу соединения дало бы границу в :30
    const options = encodeURIComponent('-c TimeZone=Asia/Kolkata');
    const kolkata = createDb(`${url}${url.includes('?') ? '&' : '?'}options=${options}`, {
      max: 1,
    });
    try {
      const { rows } = await kolkata.execute<{ TimeZone: string }>(sql`SHOW TimeZone`);
      expect(rows[0]?.TimeZone).toBe('Asia/Kolkata');
      const local = createQuestions({
        db: kolkata,
        authSecret: SECRET,
        publicKey: authorPublicKey(keys.publicKey),
        now: () => clock,
      });
      const id = await askAs(as('listener'));
      const [row] = await db
        .select({ at: schema.questions.createdAt })
        .from(schema.questions)
        .where(eq(schema.questions.id, id));
      clock = new Date(row!.at.getTime() + 45 * 60_000);
      expect(await local.inbox(as('teacher'), { status: 'new' })).toMatchObject({ items: [] });
      expect(await local.question(as('teacher'), id)).toEqual({ ok: false, error: 'not_found' });
      clock = new Date(row!.at.getTime() + HOUR);
      const later = await local.inbox(as('teacher'), { status: 'new' });
      expect(later.ok && later.items.map((q) => q.id)).toEqual([id]);
    } finally {
      await kolkata.$client.end();
    }
  });
});

describe('«Мои вопросы»', () => {
  it('каждый видит только свои вопросы и ответы на них', async () => {
    const [a, b] = [await person('listener'), await person('listener')];
    const qa = await askAs(a, question(1));
    await askAs(b, question(2));
    await service.answer(as('teacher'), qa, { visibility: 'private', body: 'Лично для А.' });
    const mine = await service.mine(a);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      id: qa,
      status: 'answered',
      answer: { public: false, number: null, body: 'Лично для А.' },
    });
    expect((await service.mine(b)).map((q) => q.body)).toEqual([question(2)]);
    expect(await service.mine(as('guest'))).toEqual([]);
  });

  it('статусы: ждёт, отвечен публично (с номером), отклонён', async () => {
    const a = await person('listener');
    const [q1, q2] = [await askAs(a, question(1)), await askAs(a, question(2))];
    const r = await service.answer(as('teacher'), q1, { visibility: 'public', body: 'Всем.' });
    await service.setStatus(as('moderator'), q2, 'rejected');
    const byId = new Map((await service.mine(a)).map((q) => [q.id, q]));
    expect(byId.get(q1)).toMatchObject({
      status: 'answered',
      answer: { public: true, number: r.ok ? r.number : -1 },
    });
    expect(byId.get(q2)).toMatchObject({ status: 'declined', answer: null });
  });

  it('свой неотвеченный вопрос можно убрать; чужой и отвеченный — нет', async () => {
    const [a, b] = [await person('listener'), await person('listener')];
    const [q1, q2] = [await askAs(a, question(1)), await askAs(a, question(2))];
    expect(await service.withdraw(b, q1)).toEqual({ ok: false, error: 'not_found' });
    await service.answer(as('teacher'), q2, { visibility: 'private', body: 'Ответ.' });
    expect(await service.withdraw(a, q2)).toEqual({ ok: false, error: 'not_found' });
    expect(await service.withdraw(a, q1)).toEqual({ ok: true });
    expect((await service.mine(a)).map((q) => q.id)).toEqual([q2]);
  });
});

describe('ответы', () => {
  it('публичный ответ получает номер, личный — нет; автору ставится письмо', async () => {
    const [q1, q2, q3] = [
      await askAs(as('listener'), question(1)),
      await askAs(as('listener'), question(2)),
      await askAs(as('listener'), question(3), false),
    ];
    const a = await service.answer(as('teacher'), q1, { visibility: 'public', body: 'Всем.' });
    const b = await service.answer(as('teacher'), q2, { visibility: 'private', body: 'Лично.' });
    const c = await service.answer(as('teacher'), q3, { visibility: 'public', body: 'Тоже.' });
    expect(a).toMatchObject({ ok: true, number: expect.any(Number) });
    expect(b).toMatchObject({ ok: true, number: null });
    const queued = await db.select().from(schema.questionNotifications);
    // у третьего автора нет конверта: письма он не просил
    expect(queued.map((q) => q.questionId).sort()).toEqual([q1, q2].sort());
    expect(c.ok).toBe(true);
  });

  it('текст вопроса для читателей правит преподаватель; у личного ответа — текст автора', async () => {
    const q1 = await askAs(as('listener'), 'Меня зовут Ахмед из Грозного, можно ли так делать?');
    const pub = await service.answer(as('teacher'), q1, {
      visibility: 'public',
      body: 'Можно.',
      questionText: 'Можно ли так делать?',
    });
    expect((await service.publicAnswer(pub.ok ? pub.number! : 0))?.questionText).toBe(
      'Можно ли так делать?',
    );
    const q2 = await askAs(as('listener'), question(2));
    const priv = await service.answer(as('teacher'), q2, {
      visibility: 'private',
      body: 'Лично.',
      questionText: 'Подмена',
    });
    const got = await service.getAnswer(as('teacher'), priv.ok ? priv.answerId : '');
    expect(got).toMatchObject({ ok: true, answer: { questionText: question(2) } });
  });

  it('на отвеченный или отклонённый вопрос второй раз не ответить', async () => {
    const q = await askAs(as('listener'));
    await service.answer(as('teacher'), q, { visibility: 'public', body: 'Раз.' });
    expect(await service.answer(as('teacher'), q, { visibility: 'public', body: 'Два.' })).toEqual({
      ok: false,
      error: 'already_saved',
    });
    const r = await askAs(as('listener'), question(5));
    await service.setStatus(as('teacher'), r, 'rejected');
    expect(await service.answer(as('teacher'), r, { visibility: 'public', body: 'Х.' })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await service.setStatus(as('teacher'), q, 'rejected')).toEqual({
      ok: false,
      error: 'changed',
    });
  });

  it('пустой ответ, чужая тема и неизвестный вопрос отклоняются', async () => {
    const q = await askAs(as('listener'));
    const teacher = as('teacher');
    expect(await service.answer(teacher, q, { visibility: 'public', body: '  \n ' })).toEqual({
      ok: false,
      error: 'bad_answer',
    });
    expect(
      await service.answer(teacher, q, {
        visibility: 'public',
        body: 'Ответ.',
        topicId: '00000000-0000-4000-8000-000000000001',
      }),
    ).toEqual({ ok: false, error: 'bad_topic' });
    expect(
      await service.answer(teacher, '00000000-0000-4000-8000-000000000002', {
        visibility: 'public',
        body: 'Ответ.',
      }),
    ).toEqual({ ok: false, error: 'not_found' });
  });

  it('похожий вопрос связывается с опубликованным ответом; ошибку можно отвязать', async () => {
    const [q1, q2, q3] = [
      await askAs(as('listener'), question(1)),
      await askAs(as('listener'), question(2)),
      await askAs(as('listener'), question(3)),
    ];
    const pub = await service.answer(as('teacher'), q1, { visibility: 'public', body: 'Всем.' });
    const priv = await service.answer(as('teacher'), q3, { visibility: 'private', body: 'Лично.' });
    const number = pub.ok ? pub.number! : -1;
    expect(await service.link(as('teacher'), q2, number + 100)).toEqual({
      ok: false,
      error: 'answer_not_found',
    });
    expect(await service.link(as('teacher'), q2, number)).toEqual({ ok: true });
    expect(await service.link(as('teacher'), q2, number)).toEqual({ ok: false, error: 'changed' });
    expect(
      (await db.select().from(schema.questionNotifications)).map((r) => r.questionId),
    ).toContain(q2);

    expect(await service.unlink(as('teacher'), q2)).toEqual({ ok: true });
    expect(
      (await db.select().from(schema.questionNotifications)).map((r) => r.questionId),
    ).not.toContain(q2);
    expect((await service.question(as('teacher'), q2)).ok && true).toBe(true);
    expect(await service.unlink(as('teacher'), q3)).toEqual({
      ok: false,
      error: 'private_answer',
    });
    expect(priv.ok).toBe(true);
  });

  it('снятый с публикации ответ пропадает у читателей, но номер сохраняется и автор его видит', async () => {
    const author = await person('listener');
    const q = await askAs(author);
    const pub = await service.answer(as('teacher'), q, { visibility: 'public', body: 'Всем.' });
    if (!pub.ok) throw new Error(pub.error);
    expect(await service.publicAnswer(pub.number!)).not.toBeNull();
    expect(
      await service.updateAnswer(as('teacher'), pub.answerId, { visibility: 'private' }),
    ).toEqual({ ok: true, number: pub.number });
    expect(await service.publicAnswer(pub.number!)).toBeNull();
    expect((await service.publicList()).items).toEqual([]);
    expect((await service.mine(author))[0]?.answer).toEqual({
      public: false,
      number: null,
      body: 'Всем.',
    });
    expect(
      await service.updateAnswer(as('teacher'), pub.answerId, {
        visibility: 'public',
        body: 'Исправленный ответ.',
      }),
    ).toEqual({ ok: true, number: pub.number });
    expect((await service.publicAnswer(pub.number!))?.body).toBe('Исправленный ответ.');
  });

  it('с ответом, снятым с публикации, новый вопрос не связать', async () => {
    const q = await askAs(as('listener'), question(1));
    const pub = await service.answer(as('teacher'), q, { visibility: 'public', body: 'Всем.' });
    if (!pub.ok) throw new Error(pub.error);
    await service.updateAnswer(as('teacher'), pub.answerId, { visibility: 'private' });
    const q2 = await askAs(as('listener'), question(2));
    expect(await service.link(as('teacher'), q2, pub.number!)).toEqual({
      ok: false,
      error: 'answer_not_found',
    });
  });
});

describe('читатели: список, поиск, похожие', () => {
  async function publish(text: string, body: string, topicId: string | null = null) {
    const q = await askAs(as('listener'), text, false);
    const r = await service.answer(as('teacher'), q, { visibility: 'public', body, topicId });
    if (!r.ok) throw new Error(r.error);
    clock = new Date(clock.getTime() + 60_000);
    return r.number!;
  }

  it('новые сверху, фильтр по теме, поиск по словам с опечаткой; личных нет', async () => {
    const t = await service.createTopic(as('teacher'), 'Пост');
    const topicId = t.ok ? t.id : null;
    const first = await publish(
      'Можно ли поститься в дороге, если поездка длинная?',
      'Можно.',
      topicId,
    );
    const second = await publish('Как совершать омовение перед намазом правильно?', 'Так.');
    const q = await askAs(as('listener'), 'Личный вопрос про семью и наследство родителей', false);
    await service.answer(as('teacher'), q, { visibility: 'private', body: 'Лично.' });

    // время публикации ставит база (now()), поэтому порядок — по номеру у равных дат
    const all = await service.publicList();
    expect(all.total).toBe(2);
    expect(all.items.map((i) => i.number).sort()).toEqual([first, second].sort());
    expect((await service.publicList({ topicId: topicId! })).items.map((i) => i.number)).toEqual([
      first,
    ]);
    expect((await service.publicList({ query: 'омовениe' })).items.map((i) => i.number)).toEqual([
      second,
    ]);
    expect((await service.publicList({ query: 'наследство' })).total).toBe(0);
    expect(all.items.find((i) => i.number === first)?.topic).toBe('Пост');
  });

  it('«Возможно, ответ уже есть»: похожий опубликованный вопрос, не личный', async () => {
    const number = await publish(
      'Можно ли читать Коран с телефона без омовения?',
      'Можно, если не касаться текста.',
    );
    await publish('Сколько ракаатов в утреннем намазе?', 'Два.');
    const q = await askAs(as('listener'), 'Можно ли читать Коран с телефона без вуду?', false);
    await service.answer(as('teacher'), q, { visibility: 'private', body: 'Лично.' });

    const found = await service.similar('можно ли читать коран с телефона, если нет омовения');
    expect(found.map((f) => f.number)).toEqual([number]);
    expect(await service.similar('коротко')).toEqual([]);
    expect(await service.similar('Совсем другой вопрос о торговле и долгах между людьми')).toEqual(
      [],
    );
    // раздел выключен — подсказки нет, как и самих страниц ответов
    await db.insert(schema.featureFlags).values({ key: 'questions', enabled: false });
    expect(await service.similar('можно ли читать коран с телефона, если нет омовения')).toEqual(
      [],
    );
  });

  it('много поисков и подсказок сразу не занимают все соединения с базой', async () => {
    // каждому запросу хватает одного соединения: в пуле теста их 4
    const t = await service.createTopic(as('teacher'), 'Намаз');
    await publish('Сколько ракаатов в утреннем намазе по сунне?', 'Два.', t.ok ? t.id : null);
    const results = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        i % 2
          ? service.similar('сколько ракаатов в утреннем намазе').then((r) => r.map((a) => a.topic))
          : service.publicList({ query: 'ракаатов' }).then((r) => r.items.map((a) => a.topic)),
      ),
    );
    expect(results).toEqual(Array(24).fill(['Намаз']));
  }, 9_000);

  it('в карте сайта — только опубликованные ответы; раздел выключен — ни одного', async () => {
    const number = await publish('Можно ли делать дуа на своём языке?', 'Можно.');
    const q = await askAs(
      as('listener'),
      'Личный вопрос, который не должен попасть в поиск',
      false,
    );
    await service.answer(as('teacher'), q, { visibility: 'private', body: 'Лично.' });
    const map = await service.sitemap();
    expect(map.map((a) => a.number)).toEqual([number]);
    // в карте сайта только день правки
    expect(map[0]!.updatedAt.toISOString()).toMatch(/T00:00:00\.000Z$/);

    await db.insert(schema.featureFlags).values({ key: 'questions', enabled: false });
    expect(await service.sitemap()).toEqual([]);
  });
});

describe('темы', () => {
  it('создать, переименовать, удалить; ответы остаются без темы', async () => {
    const teacher = as('teacher');
    expect(await service.createTopic(teacher, '   ')).toEqual({ ok: false, error: 'bad_title' });
    const t = await service.createTopic(teacher, '  Намаз  ');
    if (!t.ok) throw new Error(t.error);
    await service.createTopic(teacher, 'Пост');
    expect((await service.topics()).map((x) => x.title)).toEqual(['Намаз', 'Пост']);
    expect(await service.renameTopic(teacher, t.id, 'Молитва')).toEqual({ ok: true });
    const q = await askAs(as('listener'), question(), false);
    const a = await service.answer(teacher, q, {
      visibility: 'public',
      body: 'Ответ.',
      topicId: t.id,
    });
    expect(await service.deleteTopic(teacher, t.id)).toEqual({ ok: true });
    expect(await service.deleteTopic(teacher, t.id)).toEqual({ ok: false, error: 'not_found' });
    expect((await service.publicAnswer(a.ok ? a.number! : 0))?.topic).toBeNull();
  });
});

afterEach(() => vi.restoreAllMocks());

describe('повтор после обрыва связи (ADR 0022)', () => {
  const key = randomUUID();

  it('вопрос с тем же ключом — один, и лимит повтор не тратит', async () => {
    const me = as('listener');
    for (let i = 0; i < ASK_LIMIT.max + 2; i += 1) {
      expect(await service.ask(me, question(), { notify: true, key })).toEqual({
        ok: true,
        id: key,
      });
    }
    expect(await db.$count(schema.questions)).toBe(1);
    expect(await service.ask(me, question(7), { notify: true, key })).toEqual({
      ok: false,
      error: 'already_sent',
    });
  });

  it('два одинаковых запроса разом — один вопрос; чужой ключ ничего не рассказывает', async () => {
    const me = as('listener');
    const both = await Promise.all(
      [1, 2].map(() => service.ask(me, question(), { notify: true, key })),
    );
    expect(both).toEqual([
      { ok: true, id: key },
      { ok: true, id: key },
    ]);
    // ключ остался во вкладке от вышедшего: форма возьмёт новый и отправит снова
    expect(await service.ask(as('editor'), question(), { notify: false, key })).toEqual({
      ok: false,
      error: 'key_taken',
    });
    expect(await db.$count(schema.questionAuthorLinks)).toBe(1);
  });

  it('отказ из-за чужого ключа попытку не тратит', async () => {
    await service.ask(as('listener'), question(), { notify: false, key });
    const other = await person('listener');
    for (let i = 0; i <= ASK_LIMIT.max; i++) {
      expect(await service.ask(other, question(i), { notify: false, key })).toEqual({
        ok: false,
        error: 'key_taken',
      });
    }
    expect((await service.ask(other, question(), { notify: false })).ok).toBe(true);
  });

  it('галочку «сообщить на почту» переставили перед повтором — верна последняя', async () => {
    const me = as('listener');
    const links = () => db.$count(schema.questionAuthorLinks);
    await service.ask(me, question(), { notify: true, key });
    expect(await links()).toBe(1);
    expect((await service.ask(me, question(), { notify: false, key })).ok).toBe(true);
    expect(await links()).toBe(0);
    expect((await service.ask(me, question(), { notify: true, key })).ok).toBe(true);
    expect(await links()).toBe(1);
    // другой текст — это отказ: он ничего не меняет
    await service.ask(me, question(7), { notify: false, key });
    expect(await links()).toBe(1);
  });

  it('повтор ровно того же ответа — успех с тем же номером, письмо одно', async () => {
    const q = await askAs(as('listener'));
    const draft = { visibility: 'public' as const, body: 'Да, можно.' };
    const first = await service.answer(as('teacher'), q, draft);
    expect(first.ok).toBe(true);
    expect(await service.answer(as('teacher'), q, draft)).toEqual(first);
    expect(await db.$count(schema.answers)).toBe(1);
    expect(
      await service.answer(as('teacher'), q, { visibility: 'private', body: 'Да, можно.' }),
    ).toEqual({ ok: false, error: 'already_saved' });
    const topic = await service.createTopic(as('teacher'), 'Намаз');
    if (!topic.ok) throw new Error(topic.error);
    // тему выбрали перед повтором: молча терять её нельзя
    expect(await service.answer(as('teacher'), q, { ...draft, topicId: topic.id })).toEqual({
      ok: false,
      error: 'already_saved',
    });
  });

  it('правка ответа из старой вкладки чужую правку не затирает', async () => {
    const teacher = as('teacher');
    const q = await askAs(as('listener'));
    const a = await service.answer(teacher, q, { visibility: 'public', body: 'Первый.' });
    if (!a.ok) throw new Error(a.error);
    const opened = await service.getAnswer(teacher, a.answerId);
    if (!opened.ok) throw new Error(opened.error);
    const seen = opened.answer.version;
    const edit = (body: string) => service.updateAnswer(teacher, a.answerId, { body }, { seen });
    expect((await edit('Второй.')).ok).toBe(true);
    expect(await edit('Третий.')).toEqual({ ok: false, error: 'changed' });
    // тот же текст ещё раз — повтор после обрыва связи
    expect((await edit('Второй.')).ok).toBe(true);
    expect((await service.publicAnswer(a.number!))?.body).toBe('Второй.');
  });
});

describe('поиск по ответам (ADR 0022)', () => {
  it('слово из ответа — точно; опечатка — только по вопросам; нулевой символ не роняет', async () => {
    const q = await askAs(as('listener'), 'Сколько ракаатов в утреннем намазе?', false);
    await service.answer(as('teacher'), q, { visibility: 'public', body: 'Два обязательных.' });
    expect((await service.publicList({ query: 'обязательных' })).total).toBe(1);
    expect((await service.publicList({ query: 'ракатов' })).total).toBe(1);
    expect((await service.publicList({ query: 'обизательных' })).total).toBe(0);
    expect((await service.publicList({ query: 'намазе\0' })).total).toBe(1);
    expect((await service.publicList({ query: '\0' })).total).toBe(1);
  });
});

describe('одинаковые темы', () => {
  it('вторую «Намаз» не создать и не получить переименованием, даже разом', async () => {
    const teacher = as('teacher');
    const taken = { ok: false, error: 'topic_exists' };
    const both = await Promise.all([1, 2].map(() => service.createTopic(teacher, 'Намаз')));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both).toContainEqual(taken);
    expect(await service.createTopic(teacher, ' намаз ')).toEqual(taken);
    const other = await service.createTopic(teacher, 'Пост');
    if (!other.ok) throw new Error(other.error);
    expect(await service.renameTopic(teacher, other.id, 'НАМАЗ')).toEqual(taken);
    // свою же тему — другими буквами — можно
    expect(await service.renameTopic(teacher, other.id, 'ПОСТ')).toEqual({ ok: true });
  });
});
