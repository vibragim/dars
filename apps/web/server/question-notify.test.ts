import { inspect } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import type { MailMessage } from './mail/mailer';
import { authorPrivateKey, authorPublicKey, generateAuthorKeys } from './question-crypto';
import {
  createQuestionNotifier,
  KEY_GIVE_UP_MS,
  lastRound,
  nextRound as nextRoundIn,
  RETRY_MINUTES,
  ROUND,
} from './question-notify';
import { createQuestions, type QuestionActor, type Questions } from './questions';

const SECRET = 's'.repeat(48);
const keys = generateAuthorKeys();
const APP = 'https://lectures.example';
/** Часовой пояс сайта по умолчанию: в тестовой базе своей настройки нет. */
const ZONE = 'Europe/Moscow';
const HOUR = 3_600_000;

let db: Database;
let stop: () => Promise<void>;
let service: Questions;
let teacher: QuestionActor;
let clock: Date;
let n = 0;
const sent: MailMessage[] = [];
const mailer = { send: vi.fn(async (m: MailMessage) => void sent.push(m)) };

/** Час отправки, следующий за моментом at. */
const nextRound = (at: Date) =>
  lastRound(ZONE, new Date(lastRound(ZONE, at).getTime() + 36 * HOUR));
/**
 * Ближайшая пачка: ответы, данные сейчас, в ней. С запасом в пять минут: тест,
 * начатый за секунды до 19:00, иначе дал бы ответы уже после часа отправки.
 */
const soon = () => new Date(nextRound(new Date(Date.now() + 5 * 60_000)).getTime() + 60_000);
/** Пачка через трое с лишним суток: письмо уходит, даже если адресат один. */
const late = () =>
  new Date(nextRound(new Date(Date.now() + ROUND.maxWaitMs + HOUR)).getTime() + 60_000);

async function listener(opts: { verified?: boolean } = {}) {
  n += 1;
  const email = `author${n}@example.test`;
  const [u] = await db.insert(schema.users).values({ role: 'listener' }).returning();
  await db.insert(schema.authIdentities).values({
    userId: u!.id,
    provider: 'email',
    subject: email,
    email,
    emailVerifiedAt: opts.verified === false ? null : new Date(),
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
  });
  return { actor: { userId: u!.id, role: 'listener' } as QuestionActor, email };
}

const notifier = (privateKey = keys.privateKey) =>
  createQuestionNotifier({
    db,
    privateKey: authorPrivateKey(privateKey),
    mailer,
    appUrl: APP,
    now: () => clock,
  });

type Author = Awaited<ReturnType<typeof listener>>;

async function answered(
  text: string,
  opts: {
    notify?: boolean;
    visibility?: 'public' | 'private';
    author?: Author;
    /** Когда ответили по часам теста; иначе — по настоящим. */
    at?: Date;
  } = {},
) {
  const author = opts.author ?? (await listener());
  const r = await service.ask(author.actor, text, { notify: opts.notify ?? true });
  if (!r.ok) throw new Error(r.error);
  const a = await service.answer(teacher, r.id, {
    visibility: opts.visibility ?? 'public',
    body: 'Текст ответа преподавателя.',
  });
  if (!a.ok) throw new Error(a.error);
  if (opts.at) {
    await db
      .update(schema.questionNotifications)
      .set({ queuedAt: opts.at })
      .where(eq(schema.questionNotifications.questionId, r.id));
  }
  return { ...author, questionId: r.id, number: a.number };
}

const count = async (table: 'question_notifications' | 'question_author_links') =>
  Number(
    (await db.execute<{ n: string }>(sql.raw(`SELECT count(*) AS n FROM ${table}`))).rows[0]!.n,
  );

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [t] = await db.insert(schema.users).values({ role: 'teacher' }).returning();
  teacher = { userId: t!.id, role: 'teacher' };
});
afterAll(async () => stop?.());

beforeEach(async () => {
  // по умолчанию — пачка через трое суток: письмо одному человеку уже можно отправить
  clock = late();
  sent.length = 0;
  mailer.send.mockClear();
  mailer.send.mockImplementation(async (m: MailMessage) => void sent.push(m));
  // каждый тест — свой ограничитель частоты вопросов
  service = createQuestions({
    db,
    authSecret: SECRET,
    publicKey: authorPublicKey(keys.publicKey),
    // команда видит вопрос и отвечает на него, когда закончился его час
    now: () => new Date(Date.now() + 2 * HOUR),
  });
  await db.execute(sql`DELETE FROM question_notifications`);
  await db.execute(sql`DELETE FROM question_author_links`);
  await db.execute(sql`DELETE FROM questions`);
});

describe('час отправки', () => {
  it('последние 19:00 по времени сайта, не позже данного момента', () => {
    // Москва, UTC+3: 19:00 — это 16:00 UTC
    expect(lastRound(ZONE, new Date('2026-12-24T15:59:59Z'))).toEqual(
      new Date('2026-12-23T16:00:00Z'),
    );
    expect(lastRound(ZONE, new Date('2026-12-24T16:00:00Z'))).toEqual(
      new Date('2026-12-24T16:00:00Z'),
    );
    // через границу месяца и года
    expect(lastRound(ZONE, new Date('2027-01-01T10:00:00Z'))).toEqual(
      new Date('2026-12-31T16:00:00Z'),
    );
    // в день перехода на летнее время: накануне 19:00 по зимнему, в этот день — по летнему
    expect(lastRound('Europe/Berlin', new Date('2026-03-29T16:30:00Z'))).toEqual(
      new Date('2026-03-28T18:00:00Z'),
    );
    expect(lastRound('Europe/Berlin', new Date('2026-03-29T17:00:00Z'))).toEqual(
      new Date('2026-03-29T17:00:00Z'),
    );
  });

  it('следующий — строго позже, и через переходы на летнее и зимнее время', () => {
    expect(nextRoundIn(ZONE, new Date('2026-12-24T10:00:00Z'))).toEqual(
      new Date('2026-12-24T16:00:00Z'),
    );
    // ровно в час отправки — уже следующий день
    expect(nextRoundIn(ZONE, new Date('2026-12-24T16:00:00Z'))).toEqual(
      new Date('2026-12-25T16:00:00Z'),
    );
    // Берлин: сутки в 23 часа (29 марта) и в 25 часов (25 октября)
    expect(nextRoundIn('Europe/Berlin', new Date('2026-03-28T18:00:00Z'))).toEqual(
      new Date('2026-03-29T17:00:00Z'),
    );
    expect(nextRoundIn('Europe/Berlin', new Date('2026-10-24T17:00:00Z'))).toEqual(
      new Date('2026-10-25T18:00:00Z'),
    );
    // остров Лорд-Хау: летнее время — на полчаса (UTC+11 → UTC+10:30 5 апреля)
    expect(nextRoundIn('Australia/Lord_Howe', new Date('2026-04-04T08:00:00Z'))).toEqual(
      new Date('2026-04-05T08:30:00Z'),
    );
  });
});

describe('письмо «на ваш вопрос ответили»', () => {
  it('уходит автору один раз; в письме нет ни вопроса, ни ответа, ни номера', async () => {
    const q = await answered('Можно ли читать Коран с телефона без омовения?');
    expect(await notifier().runOnce()).toEqual({
      sent: 1,
      skipped: 0,
      retried: 0,
      dropped: 0,
      keyErrors: 0,
      waiting: 0,
    });
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toBe(q.email);
    expect(mail.subject).toBe('Ответ на ваш вопрос');
    expect(mail.text).toContain(`${APP}/questions/my`);
    for (const secret of [
      'Коран',
      'Текст ответа',
      `№ ${q.number}`,
      `/q/${q.number}`,
      q.questionId,
    ]) {
      expect(mail.text).not.toContain(secret);
    }
    // конверт больше не нужен: связь «вопрос → автор» удалена
    expect(await count('question_author_links')).toBe(0);
    expect(await count('question_notifications')).toBe(0);
    expect((await notifier().runOnce()).sent).toBe(0);
  });

  it('на языке автора', async () => {
    await db.insert(schema.siteSettings).values({
      key: 'site.locales',
      value: { enabled: ['ru', 'ar'], default: 'ru' },
    });
    const author = await listener();
    await db
      .update(schema.users)
      .set({ locale: 'ar' })
      .where(eq(schema.users.id, author.actor.userId));
    await answered('Можно ли слушать уроки в дороге?', { author });
    await notifier().runOnce();
    expect(sent.map((m) => m.subject)).toEqual(['إجابة عن سؤالك']);
  });

  it('личный ответ — тоже письмо; без просьбы автора письма нет', async () => {
    await answered('Личный вопрос о семье и о том, как поступить правильно?', {
      visibility: 'private',
    });
    await answered('Вопрос без просьбы сообщить об ответе на почту?', { notify: false });
    expect((await notifier().runOnce()).sent).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it('вопрос снова ждёт ответа — письма нет, конверт остаётся', async () => {
    const q = await answered('Вопрос, который по ошибке связали не с тем ответом?');
    // письмо уже стоит в очереди; отвязываем «вручную», минуя сервис
    await db
      .update(schema.questions)
      .set({ status: 'new', answerId: null })
      .where(eq(schema.questions.id, q.questionId));
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, skipped: 1 });
    expect(await count('question_author_links')).toBe(1);
  });

  it('сбой почты — повтор позже; после всех повторов конверт удаляется', async () => {
    await answered('Вопрос, на который почта сначала не принимает письмо?');
    mailer.send.mockRejectedValue(new Error('smtp down'));
    const start = clock.getTime();
    expect(await notifier().runOnce()).toMatchObject({ retried: 1 });
    const [job] = await db.select().from(schema.questionNotifications);
    expect(job!.attempts).toBe(1);
    expect(job!.nextAttemptAt.getTime()).toBe(start + RETRY_MINUTES[0] * 60_000);
    // пачка своё решила: повтор не ждёт следующего вечера; задание никем не занято
    expect(job!.releasedAt).not.toBeNull();
    expect(job!.leaseUntil).toBeNull();
    // до срока — не трогаем
    expect(await notifier().runOnce()).toMatchObject({ retried: 0, sent: 0 });

    for (let i = 0; i < RETRY_MINUTES.length; i++) {
      clock = new Date(clock.getTime() + 25 * HOUR);
      await notifier().runOnce();
    }
    expect(await count('question_notifications')).toBe(0);
    expect(await count('question_author_links')).toBe(0);
    expect(mailer.send).toHaveBeenCalledTimes(RETRY_MINUTES.length + 1);
  });

  it('ящика автора нет — письмо и конверт сняты без повтора', async () => {
    await answered('Вопрос от человека, чей ящик закрыли?');
    mailer.send.mockRejectedValue(
      Object.assign(new Error('rejected'), {
        command: 'RCPT TO',
        responseCode: 550,
        response: '550 5.1.1 No such user',
      }),
    );
    expect(await notifier().runOnce()).toMatchObject({ dropped: 1, retried: 0 });
    expect(await count('question_notifications')).toBe(0);
    expect(await count('question_author_links')).toBe(0);
  });

  it('чужой закрытый ключ: письма нет, конверт цел, повтор со следующей пачкой', async () => {
    await answered('Вопрос, когда у обработчика оказался не тот ключ?');
    const wrong = generateAuthorKeys().privateKey;
    expect(await notifier(wrong).runOnce()).toMatchObject({ keyErrors: 1, sent: 0 });
    expect(await count('question_author_links')).toBe(1);
    const [job] = await db.select().from(schema.questionNotifications);
    expect(job!.attempts).toBe(0);
    expect(job!.releasedAt).toBeNull();
    // до следующей пачки: раньше её письмо всё равно не уйдёт
    expect(job!.nextAttemptAt).toEqual(nextRound(clock));
    // ключ поправили: письмо уходит со следующей пачкой, ожидание не начинается заново
    clock = new Date(clock.getTime() + HOUR);
    expect((await notifier().runOnce()).sent).toBe(0);
    clock = new Date(nextRound(clock).getTime() + 60_000);
    expect((await notifier().runOnce()).sent).toBe(1);
  });

  it('не тот ключ за полчаса до пачки: ключ поправили — письмо уходит с этой пачкой', async () => {
    await answered('Вопрос, когда ключ поправили перед самой пачкой?');
    const round = nextRound(late());
    clock = new Date(round.getTime() - 30 * 60_000);
    expect(await notifier(generateAuthorKeys().privateKey).runOnce()).toMatchObject({
      keyErrors: 1,
    });
    clock = new Date(round.getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1, keyErrors: 0 });
  });

  it('у автора больше нет подтверждённой почты или аккаунт удалён — письма нет, конверт удалён', async () => {
    const gone = await answered('Вопрос автора, который потом удалил аккаунт?');
    await db
      .update(schema.users)
      .set({ deletedAt: new Date() })
      .where(eq(schema.users.id, gone.actor.userId));
    const unverified = await answered('Вопрос автора, у которого почта больше не подтверждена?');
    await db
      .update(schema.authIdentities)
      .set({ emailVerifiedAt: null })
      .where(eq(schema.authIdentities.userId, unverified.actor.userId));
    // ждали дольше трёх суток: отправить некуда — ждать больше незачем
    expect(await notifier().runOnce()).toMatchObject({ skipped: 2, sent: 0 });
    expect(await count('question_author_links')).toBe(0);
    expect(await count('question_notifications')).toBe(0);
  });

  it('не тот ключ у уже решённого письма: повтор через час, конверт цел', async () => {
    await answered('Вопрос, письмо о котором ушло на повтор, а потом сменился ключ?');
    mailer.send.mockRejectedValueOnce(new Error('smtp down'));
    expect(await notifier().runOnce()).toMatchObject({ retried: 1 });
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000);
    expect(await notifier(generateAuthorKeys().privateKey).runOnce()).toMatchObject({
      keyErrors: 1,
      sent: 0,
    });
    const [job] = await db.select().from(schema.questionNotifications);
    expect(job!.nextAttemptAt.getTime()).toBe(clock.getTime() + HOUR);
    expect(job!.attempts).toBe(1);
    expect(await count('question_author_links')).toBe(1);
    clock = new Date(clock.getTime() + HOUR);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1 });
  });

  it('конверт, который две недели не открывается ключом, удаляется: письмо уже не уйдёт', async () => {
    await answered('Вопрос, конверт которого не открыть этим ключом?');
    const wrong = generateAuthorKeys().privateKey;
    expect(await notifier(wrong).runOnce()).toMatchObject({ keyErrors: 1, dropped: 0 });
    expect(await count('question_author_links')).toBe(1);
    const back = `${Math.ceil(KEY_GIVE_UP_MS / 86_400_000) + 1} days`;
    await db.execute(sql`UPDATE question_notifications
      SET queued_at = queued_at - ${back}::interval,
          next_attempt_at = next_attempt_at - ${back}::interval`);
    expect(await notifier(wrong).runOnce()).toMatchObject({ keyErrors: 1, dropped: 1 });
    expect(await count('question_notifications')).toBe(0);
    expect(await count('question_author_links')).toBe(0);
  });

  it('два обработчика сразу: каждое письмо уходит ровно один раз', async () => {
    clock = soon();
    for (let i = 0; i < 6; i++) await answered(`Вопрос номер ${i} для двух обработчиков сразу?`);
    const [a, b] = await Promise.all([notifier().runOnce(), notifier().runOnce()]);
    expect(a.sent + b.sent).toBe(6);
    expect(new Set(sent.map((m) => m.to)).size).toBe(6);
    expect(sent).toHaveLength(6);
  });

  it('второй обработчик, запущенный посреди пачки первого, писем не дублирует', async () => {
    clock = soon();
    for (let i = 0; i < 6; i++) await answered(`Вопрос номер ${i} медленной пачки?`);
    mailer.send.mockImplementation(async (m: MailMessage) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      sent.push(m);
    });
    const first = notifier().runOnce();
    await vi.waitFor(() => expect(mailer.send).toHaveBeenCalled(), { timeout: 10_000 });
    const second = await notifier().runOnce();
    expect(second).toMatchObject({ sent: 0 });
    expect(await first).toMatchObject({ sent: 6 });
    expect(new Set(sent.map((m) => m.to)).size).toBe(6);
    expect(sent).toHaveLength(6);
  });

  it('повтор после сбоя почты — одно письмо человеку обо всех его ответах', async () => {
    clock = soon();
    const author = await listener();
    for (let i = 0; i < 3; i++) {
      await answered(`Вопрос ${i} автора, у которого не принимала почта?`, { author });
    }
    await answered('Вопрос второго человека в той же пачке?');
    await answered('Вопрос третьего человека в той же пачке?');
    let down = true;
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (down && m.to === author.email) throw new Error('smtp down');
      sent.push(m);
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 2, retried: 1 });
    down = false;
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1, retried: 0 });
    expect(sent.filter((m) => m.to === author.email)).toHaveLength(1);
    expect(await count('question_notifications')).toBe(0);
    expect(await count('question_author_links')).toBe(0);
  });

  it('повтор и новый ответ тому же человеку — одно письмо с вечерней пачкой', async () => {
    clock = soon();
    const author = await listener();
    await answered('Первый вопрос автора, письмо о котором не ушло?', { author });
    await answered('Вопрос второго человека в первой пачке?');
    await answered('Вопрос третьего человека в первой пачке?');
    let down = true;
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (down && m.to === author.email) throw new Error('smtp down');
      sent.push(m);
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 2, retried: 1 });
    down = false;
    await answered('Второй вопрос того же автора, ответ на который дали позже?', { author });
    await answered('Вопрос четвёртого человека во второй пачке?');
    await answered('Вопрос пятого человека во второй пачке?');
    clock = new Date(nextRound(clock).getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 3 });
    expect(sent.filter((m) => m.to === author.email)).toHaveLength(1);
    expect(await count('question_notifications')).toBe(0);
  });

  it('обработчик встал посреди пачки — остальные письма уходят, когда истечёт его срок', async () => {
    clock = soon();
    for (let i = 0; i < 3; i++) await answered(`Вопрос ${i} пачки, которую не доотправили?`);
    // первое письмо «зависло», обработчик так и не вернулся
    mailer.send.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
    void notifier().runOnce();
    await vi.waitFor(() => expect(mailer.send).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    // пока его срок не вышел, письма никто другой не трогает
    expect(await notifier().runOnce()).toMatchObject({ sent: 0 });
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 3 });
    expect(new Set(sent.map((m) => m.to)).size).toBe(3);
    expect(await count('question_notifications')).toBe(0);
  });

  it('ошибка базы на одном письме не останавливает остальные; это письмо уходит позже', async () => {
    clock = soon();
    const stuck = await answered('Вопрос, письмо о котором споткнулось об ошибку базы?');
    const others = [
      await answered('Вопрос второго человека в той же пачке?'),
      await answered('Вопрос третьего человека в той же пачке?'),
    ];
    // сбой при продлении срока задания — уже после того, как пачка решена
    await db.execute(
      sql.raw(`CREATE FUNCTION test_lease_blip() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.lease_until IS NOT NULL AND OLD.question_id = '${stuck.questionId}' THEN
          RAISE EXCEPTION 'test: database blip';
        END IF;
        RETURN NEW;
      END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER test_lease_blip BEFORE UPDATE ON question_notifications
        FOR EACH ROW EXECUTE FUNCTION test_lease_blip()`),
    );
    try {
      const error: unknown = await notifier()
        .runOnce()
        .then(() => null)
        .catch((e: unknown) => e);
      // наружу — только код ошибки базы, без запроса и его параметров (id, адреса)
      expect(error).toMatchObject({ name: 'NotifyFailure', code: 'P0001' });
      const shown = inspect(error);
      for (const secret of [stuck.questionId, stuck.actor.userId, stuck.email]) {
        expect(shown).not.toContain(secret);
      }
      expect(sent.map((m) => m.to).sort()).toEqual(others.map((o) => o.email).sort());
    } finally {
      await db.execute(sql`DROP TRIGGER test_lease_blip ON question_notifications`);
      await db.execute(sql`DROP FUNCTION test_lease_blip()`);
    }
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1 });
    expect(sent.filter((m) => m.to === stuck.email)).toHaveLength(1);
    expect(await count('question_notifications')).toBe(0);
  });

  it('у каждого ответа свои повторы: новый ответ не теряет их из-за прежнего', async () => {
    clock = soon();
    const author = await listener();
    const old = await answered('Первый вопрос автора, письмо о котором долго не уходит?', {
      author,
    });
    await answered('Вопрос второго человека в первой пачке?');
    await answered('Вопрос третьего человека в первой пачке?');
    let down = true;
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (down && m.to === author.email) throw new Error('smtp down');
      sent.push(m);
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 2, retried: 1 });
    // у прежнего письма почти не осталось попыток
    await db
      .update(schema.questionNotifications)
      .set({ attempts: RETRY_MINUTES.length - 1 })
      .where(eq(schema.questionNotifications.questionId, old.questionId));
    const fresh = await answered('Второй вопрос того же автора?', { author });
    await answered('Вопрос четвёртого человека во второй пачке?');
    await answered('Вопрос пятого человека во второй пачке?');
    clock = new Date(nextRound(clock).getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 2, retried: 1 });
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000);
    // у прежнего ответа попытки кончились, у нового — нет
    expect(await notifier().runOnce()).toMatchObject({ dropped: 1, retried: 1 });
    const jobs = await db.select().from(schema.questionNotifications);
    expect(jobs.map((j) => [j.questionId, j.attempts])).toEqual([[fresh.questionId, 2]]);
    down = false;
    clock = new Date(clock.getTime() + RETRY_MINUTES[1] * 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1 });
    expect(sent.filter((m) => m.to === author.email)).toHaveLength(1);
    expect(await count('question_author_links')).toBe(0);
  });

  it('остановка посреди пачки: оставшиеся письма сразу свободны для следующего запуска', async () => {
    clock = soon();
    for (let i = 0; i < 3; i++) await answered(`Вопрос ${i} пачки, которую остановили?`);
    let stopping = false;
    mailer.send.mockImplementationOnce(async (m: MailMessage) => {
      sent.push(m);
      stopping = true;
    });
    expect(await notifier().runOnce({ stop: () => stopping })).toMatchObject({ sent: 1 });
    const jobs = await db.select().from(schema.questionNotifications);
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => j.releasedAt !== null && j.leaseUntil === null)).toBe(true);
    // без ожидания срока захвата
    expect(await notifier().runOnce()).toMatchObject({ sent: 2 });
    expect(new Set(sent.map((m) => m.to)).size).toBe(3);
  });

  it('вопрос отвязали и снова привязали, пока уходило его письмо: новое задание и конверт целы', async () => {
    clock = soon();
    const qs = [
      await answered('Вопрос первого человека, который отвяжут и привяжут?'),
      await answered('Вопрос второго человека в той же пачке?'),
      await answered('Вопрос третьего человека в той же пачке?'),
    ];
    const target = qs[0]!;
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (m.to === target.email) {
        expect(await service.unlink(teacher, target.questionId)).toEqual({ ok: true });
        expect(await service.link(teacher, target.questionId, target.number!)).toEqual({
          ok: true,
        });
      }
      sent.push(m);
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 3 });
    const [job] = await db.select().from(schema.questionNotifications);
    expect(job).toMatchObject({ questionId: target.questionId, releasedAt: null, attempts: 0 });
    expect(await count('question_author_links')).toBe(1);
  });

  it('состояние для кабинета берётся из базы: не тот ключ и ждущие повтора видны и после перезапуска', async () => {
    await answered('Вопрос для проверки состояния обработчика?');
    expect(await notifier().health()).toEqual({ unreadable: 0, retrying: 0 });
    expect(await notifier(generateAuthorKeys().privateKey).health()).toEqual({
      unreadable: 1,
      retrying: 0,
    });
    mailer.send.mockRejectedValueOnce(new Error('smtp down'));
    await notifier().runOnce();
    // новый обработчик — как после перезапуска
    expect(await notifier().health()).toEqual({ unreadable: 0, retrying: 1 });
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1 });
    expect(await notifier().health()).toEqual({ unreadable: 0, retrying: 0 });
  });

  it('обработчик ничего не пишет в журнал процесса', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    try {
      await answered('Вопрос для проверки журнала обработчика?');
      mailer.send.mockRejectedValueOnce(new Error('smtp down'));
      await notifier().runOnce();
      await notifier(generateAuthorKeys().privateKey).runOnce();
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('пачка: по времени письма не узнать, чей вопрос', () => {
  it('ответ после часа отправки ждёт следующей пачки', async () => {
    const before = new Date();
    for (let i = 0; i < 3; i++) await answered(`Вопрос ${i}, отвеченный после семи вечера?`);
    // последний час отправки был раньше ответов: эти письма — в следующую пачку
    clock = before;
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, waiting: 0 });
    clock = soon();
    expect((await notifier().runOnce()).sent).toBe(3);
  });

  it('меньше трёх адресатов — письма ждут; с третьим уходят все сразу', async () => {
    clock = soon();
    const a = await answered('Первый вопрос, письмо о котором ждёт пачки?');
    const b = await answered('Второй вопрос, письмо о котором ждёт пачки?');
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, waiting: 2 });
    expect(sent).toHaveLength(0);
    expect(await count('question_author_links')).toBe(2);

    const c = await answered('Третий вопрос, с которым пачка набралась?');
    expect(await notifier().runOnce()).toMatchObject({ sent: 3, waiting: 0 });
    expect(sent.map((m) => m.to).sort()).toEqual([a.email, b.email, c.email].sort());
  });

  it('адресат считается один раз: три ответа одному человеку — ещё не пачка', async () => {
    clock = soon();
    const author = await listener();
    for (let i = 0; i < 3; i++) {
      await answered(`Вопрос ${i} одного и того же автора о намазе?`, { author });
    }
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, waiting: 3 });

    await answered('Вопрос второго человека, который ждёт пачки?');
    await answered('Вопрос третьего человека, с которым пачка набралась?');
    expect(await notifier().runOnce()).toMatchObject({ sent: 3 });
    // одному человеку — одно письмо, сколько бы ответов ни было
    expect(sent.filter((m) => m.to === author.email)).toHaveLength(1);
    expect(await count('question_notifications')).toBe(0);
    expect(await count('question_author_links')).toBe(0);
  });

  it('кому сейчас не отправить, в пачку не считается, но его письмо не пропадает', async () => {
    clock = soon();
    const blocked = await answered('Вопрос автора, которого на время заблокировали?');
    await answered('Вопрос второго человека, который ждёт пачки?');
    await answered('Вопрос третьего человека, который ждёт пачки?');
    const setStatus = (status: 'active' | 'blocked') =>
      db.update(schema.users).set({ status }).where(eq(schema.users.id, blocked.actor.userId));
    await setStatus('blocked');
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, waiting: 3, skipped: 0 });
    expect(sent).toHaveLength(0);
    expect(await count('question_author_links')).toBe(3);
    // разблокировали: на следующий вечер пачка из трёх
    await setStatus('active');
    clock = new Date(nextRound(clock).getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 3 });
    expect(sent.map((m) => m.to)).toContain(blocked.email);
  });

  it('пачку решают раз в вечер: в тот же вечер её больше не пересматривают', async () => {
    clock = soon();
    await answered('Первый вопрос пачки этого вечера?');
    await answered('Второй вопрос пачки этого вечера?');
    const worker = notifier();
    expect(await worker.runOnce()).toMatchObject({ sent: 0, waiting: 2 });
    // ответ, записанный уже после решения (его транзакция началась до 19:00)
    await answered('Третий вопрос, ответ на который записался чуть позже?');
    clock = new Date(clock.getTime() + 60_000);
    expect(await worker.runOnce()).toMatchObject({ sent: 0 });
    clock = new Date(nextRound(clock).getTime() + 60_000);
    expect(await worker.runOnce()).toMatchObject({ sent: 3 });
  });

  it('ждущие повтора не считаются в пачку из трёх', async () => {
    clock = soon();
    const author = await listener();
    await answered('Вопрос автора, у которого не принимала почта?', { author });
    await answered('Вопрос второго человека в первой пачке?');
    await answered('Вопрос третьего человека в первой пачке?');
    let down = true;
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (down && m.to === author.email) throw new Error('smtp down');
      sent.push(m);
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 2, retried: 1 });
    down = false;
    // ответили после первой пачки: по настоящим часам у 19:00 ожидание вышло бы дольше трёх суток
    await answered('Вопрос четвёртого человека, который ждёт пачки?', { at: clock });
    await answered('Вопрос пятого человека, который ждёт пачки?', { at: clock });
    clock = new Date(nextRound(clock).getTime() + 60_000);
    // свежих адресатов двое — пачка ждёт; повтор уходит сам по себе
    expect(await notifier().runOnce()).toMatchObject({ waiting: 2, sent: 1 });
    expect(sent.filter((m) => m.to === author.email)).toHaveLength(1);
  });

  it('одинокое письмо уходит в последний вечер, пока ожидание не больше трёх суток', async () => {
    await answered('Единственный вопрос, на который ответили за эти дни?');
    const [job] = await db.select().from(schema.questionNotifications);
    const queued = job!.queuedAt.getTime();
    // вечера, когда письмо может уйти; следующий за последним был бы позже трёх суток
    const rounds = [nextRound(job!.queuedAt)];
    while (nextRound(rounds.at(-1)!).getTime() - queued <= ROUND.maxWaitMs) {
      rounds.push(nextRound(rounds.at(-1)!));
    }
    const [before, last] = rounds.slice(-2) as [Date, Date];
    expect(last.getTime() - queued).toBeLessThanOrEqual(ROUND.maxWaitMs);
    clock = new Date(before.getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 0, waiting: 1 });
    clock = new Date(last.getTime() + 60_000);
    expect(await notifier().runOnce()).toMatchObject({ sent: 1, waiting: 0 });
  });

  it('вопрос отвязали, пока уходила пачка, — этому автору письма нет', async () => {
    clock = soon();
    for (let i = 0; i < 3; i++) await answered(`Вопрос ${i} пачки, которую прервали?`);
    mailer.send.mockImplementationOnce(async (m: MailMessage) => {
      sent.push(m);
      // пока уходило первое письмо, преподаватель отвязал вопросы от ответа
      await db.update(schema.questions).set({ status: 'new', answerId: null });
    });
    expect(await notifier().runOnce()).toMatchObject({ sent: 1, skipped: 2 });
    expect(sent).toHaveLength(1);
    // у отвязанных конверт остаётся: письмо уйдёт, когда ответят снова
    expect(await count('question_author_links')).toBe(2);
  });
});
