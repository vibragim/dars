import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { browser, decrypt } from '../test/push';
import { dateIn, zonedTime } from '@/lib/zone-time';
import type { MailMessage } from './mail/mailer';
import { createNewsPosts, type NewsActor, type NewsInput } from './news-posts';
import { createNotifyDispatcher, excerpt, type PushSender } from './notify-dispatch';
import { nextRound, RETRY_MINUTES } from './question-notify';
import { createQuizzes, type QuizActor } from './quizzes';
import { generatePushKeys, vapidKeys } from './web-push';

/**
 * Обработчик уведомлений (ADR 0020): записи «Новостей» — сразу, сводка — в
 * 19:00 по времени сайта. Что и куда — как включил человек, проверяется ещё
 * раз перед отправкой; доставленный канал не повторяется.
 */

const ZONE = 'Europe/Moscow';
const APP = 'https://lectures.example';
const DAY = 86_400_000;
const pair = generatePushKeys();
const KEYS = vapidKeys(pair.publicKey, pair.privateKey);

let db: Database;
let stop: () => Promise<void>;
let clock: Date;
let teacher: NewsActor;
let sent: MailMessage[];
let mailFails: number;
let pushStatus: number[];
let pushed: Array<{ url: string; headers: Record<string, string>; body: Buffer }>;
/** Что сделать, пока служба push «отвечает» (проверки того, что уже сохранено). */
let onPush: (() => Promise<void>) | null;
const devices = new Map<string, ReturnType<typeof browser>>();
let serial = 0;

async function deliver(m: MailMessage) {
  if (mailFails > 0) {
    mailFails -= 1;
    throw new Error('smtp down');
  }
  sent.push(m);
}

const mailer = {
  send: vi.fn(deliver),
};
/** Так nodemailer сообщает, что сервер не принял адрес (mail/mailer.test.ts). */
const noSuchBox = () =>
  Object.assign(new Error('Can’t send mail'), {
    command: 'RCPT TO',
    responseCode: 550,
    response: '550 5.1.1 No such user',
  });
const sendPush: PushSender = async (request) => {
  pushed.push(request);
  const hook = onPush;
  onPush = null;
  if (hook) await hook();
  return pushStatus.shift() ?? 201;
};

const dispatcher = (push = true) =>
  createNotifyDispatcher({
    db,
    mailer,
    appUrl: APP,
    push: push ? KEYS : null,
    sendPush,
    now: () => clock,
  });

/** Что увидит браузер: расшифрованное содержимое push. */
function opened(request: { url: string; body: Buffer }) {
  const device = devices.get(request.url)!;
  return JSON.parse(decrypt(request.body, device.privateKey, device.auth).toString());
}

async function person(
  opts: {
    push?: boolean | number;
    mail?: boolean;
    locale?: 'ru' | 'ar';
    settings?: Partial<typeof schema.notificationSettings.$inferInsert>;
  } = {},
) {
  serial += 1;
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'listener', locale: opts.locale ?? 'ru' })
    .returning();
  const id = u!.id;
  const email = `reader${serial}@example.test`;
  await db.insert(schema.authIdentities).values({
    userId: id,
    provider: 'email',
    subject: email,
    email,
    emailVerifiedAt: new Date(),
    passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
  });
  const endpoints: string[] = [];
  for (let n = 0; n < (opts.push === true ? 1 : opts.push || 0); n += 1) {
    const b = browser(`https://fcm.googleapis.com/fcm/send/device-${serial}-${n}`);
    devices.set(b.target.endpoint, b);
    endpoints.push(b.target.endpoint);
    await db.insert(schema.pushSubscriptions).values({ userId: id, ...b.target });
  }
  const endpoint = endpoints[0] ?? null;
  if (opts.mail || opts.settings) {
    await db
      .insert(schema.notificationSettings)
      .values({ userId: id, email: opts.mail ?? false, ...opts.settings });
  }
  return {
    id,
    email,
    endpoint,
    endpoints,
    actor: { userId: id, role: 'listener' } as QuizActor,
  };
}

async function playlist(title = 'Книга единобожия', sectionId: string | null = null) {
  serial += 1;
  const [row] = await db
    .insert(schema.collections)
    .values({
      kind: 'playlist',
      slug: `kniga-${serial}`,
      title: { ru: title },
      status: 'published',
      sectionId,
    })
    .returning();
  return row!;
}

/** Раздел, скрытый от слушателей: его уроки и плейлисты не видны. */
async function hiddenSection() {
  serial += 1;
  const [row] = await db
    .insert(schema.sections)
    .values({
      key: `hidden-${serial}`,
      kind: 'playlists',
      navKey: 'lectures',
      label: { ru: 'Скрытый раздел' },
      position: 100 + serial,
      visible: false,
    })
    .returning();
  return row!;
}

/** Урок выходит на сайт — база сама записывает событие для сводки. */
async function lesson(collectionId: string, title = 'Урок 1', sectionId: string | null = null) {
  serial += 1;
  const [row] = await db
    .insert(schema.contentItems)
    .values({
      type: 'lesson',
      format: 'video',
      slug: `urok-${serial}`,
      title: { ru: title },
      sectionId,
      status: 'published',
      verifiedBy: teacher.userId,
      verifiedAt: new Date(),
      publishedAt: new Date(),
    })
    .returning();
  await db
    .insert(schema.collectionItems)
    .values({ collectionId, contentItemId: row!.id, position: serial });
  return row!;
}

const follow = (userId: string, collectionId: string) =>
  db.insert(schema.collectionFollows).values({ userId, collectionId });

const pending = async () =>
  db.select().from(schema.notificationJobs).orderBy(schema.notificationJobs.createdAt);

/** Вечер сводки: первое 19:00 по времени сайта после «сейчас» и минута сверху. */
const evening = () => new Date(nextRound(ZONE, new Date()).getTime() + 60_000);

const posts = () => createNewsPosts({ db, now: () => clock });
const version = async (id: string) => new Date((await posts().teamGet(teacher, id))!.version);

async function notified(input: Partial<NewsInput> = {}) {
  const r = await posts().create(
    teacher,
    {
      kind: 'announcement',
      title: 'Урок в пятницу переносится',
      body: 'Встречаемся в субботу\nв то же время.',
      link: 'https://t.me/example_channel/5',
      startsOn: null,
      startsTime: null,
      platform: null,
      ...input,
    },
    { publish: true, notify: true },
  );
  if (!r.ok) throw new Error(`post: ${JSON.stringify(r)}`);
  // задания ставит база своим временем: обработчик смотрит чуть позже
  clock = new Date(Math.max(clock.getTime(), Date.now() + 1000));
  return r.id;
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [u] = await db.insert(schema.users).values({ role: 'teacher' }).returning();
  teacher = { userId: u!.id, role: 'teacher' };
  await db.insert(schema.siteSettings).values([
    { key: 'site.time_zone', value: ZONE },
    { key: 'site.name', value: { ru: 'Школа лектора' } },
    { key: 'site.locales', value: { enabled: ['ru', 'ar'], default: 'ru' } },
  ]);
});
afterAll(async () => stop?.());

beforeEach(async () => {
  clock = new Date();
  sent = [];
  pushed = [];
  pushStatus = [];
  onPush = null;
  mailFails = 0;
  mailer.send.mockReset().mockImplementation(deliver);
  for (const table of [
    'notification_jobs',
    'news_posts',
    'push_subscriptions',
    'notification_settings',
    'collection_follows',
    'review_reminders',
    'feature_flags',
  ]) {
    await db.execute(sql.raw(`DELETE FROM ${table}`));
  }
  // прежние события сводки — как уже разосланные
  await db.execute(sql`UPDATE lesson_events SET processed_at = now() WHERE processed_at IS NULL`);
});

describe('сводка в 19:00', () => {
  it('новый урок — тем, кто следит за плейлистом и кому есть куда доставить', async () => {
    const list = await playlist();
    const pushReader = await person({ push: true });
    const mailReader = await person({ mail: true });
    const stranger = await person({ push: true });
    const off = await person({ push: true, settings: { lessons: false } });
    const nowhere = await person();
    for (const p of [pushReader, mailReader, off, nowhere]) await follow(p.id, list.id);
    void stranger;
    const item = await lesson(list.id, 'Урок 5. Смысл единобожия');
    clock = evening();
    const run = await dispatcher().runOnce();
    expect(run).toMatchObject({ digests: 2, delivered: 2, pushes: 1, emails: 1 });
    expect(pushed.map((p) => p.url)).toEqual([pushReader.endpoint]);
    const roundOn = dateIn(ZONE, nextRound(ZONE, new Date()));
    expect(opened(pushed[0]!)).toEqual({
      title: 'Новый урок',
      body: 'Урок 5. Смысл единобожия — Книга единобожия',
      url: `/l/${item.slug}?list=${list.slug}`,
      tag: `digest-${roundOn}`,
      // значок сайта — тот же, что в манифесте (site.assets)
      icon: '/site/demo/icon-192.png',
    });
    expect(pushed[0]!.headers).toMatchObject({
      'Content-Encoding': 'aes128gcm',
      Urgency: 'normal',
    });
    expect(pushed[0]!.headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: mailReader.email,
      subject: 'Новый урок: Урок 5. Смысл единобожия',
      listUnsubscribe: `${APP}/me/notifications`,
    });
    expect(sent[0]!.text).toContain(`${APP}/l/${item.slug}?list=${list.slug}`);
    expect(sent[0]!.text).toContain(`Настроить или выключить: ${APP}/me/notifications`);
    expect(await pending()).toEqual([]);
    // перезапуск в тот же вечер ничего не удваивает
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0, pushes: 0, emails: 0 });
  });

  it('push и письмо — на языке получателя', async () => {
    const list = await playlist();
    const arabic = await person({ push: true, mail: true, locale: 'ar' });
    const russian = await person({ mail: true });
    for (const p of [arabic, russian]) await follow(p.id, list.id);
    await lesson(list.id, 'Урок 6');
    clock = evening();
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1, emails: 2 });
    expect(opened(pushed[0]!)).toMatchObject({ title: 'درس جديد' });
    const subject = (to: string) => sent.find((m) => m.to === to)!.subject;
    expect(subject(arabic.email)).toBe('درس جديد: \u2068Урок 6\u2069');
    expect(subject(russian.email)).toBe('Новый урок: Урок 6');
  });

  it('урок после 19:00 ждёт следующего вечера; давний — без уведомления', async () => {
    const list = await playlist();
    const reader = await person({ push: true });
    await follow(reader.id, list.id);
    const late = await lesson(list.id, 'Урок вечером');
    // сейчас: последнее 19:00 было раньше, чем вышел урок
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0 });
    const old = await lesson(list.id, 'Давний урок');
    await db
      .update(schema.lessonEvents)
      .set({ publishedAt: new Date(Date.now() - 5 * DAY) })
      .where(eq(schema.lessonEvents.contentItemId, old.id));
    clock = evening();
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 1, pushes: 1 });
    expect(opened(pushed[0]!).url).toBe(`/l/${late.slug}?list=${list.slug}`);
    const [event] = await db
      .select()
      .from(schema.lessonEvents)
      .where(eq(schema.lessonEvents.contentItemId, old.id));
    expect(event!.processedAt).not.toBeNull();
  });

  it('несколько уроков одного плейлиста — одно уведомление со ссылкой на плейлист', async () => {
    const list = await playlist('Сира');
    const reader = await person({ push: true, mail: true });
    await follow(reader.id, list.id);
    await lesson(list.id, 'Урок 1');
    await lesson(list.id, 'Урок 2');
    clock = evening();
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 1, pushes: 1, emails: 1 });
    expect(opened(pushed[0]!)).toMatchObject({
      title: 'Новые уроки: 2',
      body: 'Сира',
      url: `/p/${list.slug}`,
    });
    expect(sent[0]!.subject).toBe('Новые уроки');
    expect(sent[0]!.text.indexOf('Урок 1')).toBeLessThan(sent[0]!.text.indexOf('Урок 2'));
  });

  it('скрытое от слушателей в сводку не попадает: урок ждёт, пока раздел не откроют', async () => {
    const hidden = await hiddenSection();
    const open = await playlist('Открытый плейлист');
    const closed = await playlist('Плейлист в скрытом разделе', hidden.id);
    const reader = await person({ push: true });
    await follow(reader.id, open.id);
    await follow(reader.id, closed.id);
    const inHidden = await lesson(open.id, 'Урок в скрытом разделе', hidden.id);
    await lesson(closed.id, 'Урок скрытого плейлиста');
    clock = evening();
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0, pushes: 0 });
    const [event] = await db
      .select()
      .from(schema.lessonEvents)
      .where(eq(schema.lessonEvents.contentItemId, inHidden.id));
    // раздел откроют в эти дни — урок попадёт в сводку
    expect(event!.processedAt).toBeNull();
  });

  it('урок ещё ни в одном плейлисте ждёт: положили в эти дни — попадает в сводку', async () => {
    const list = await playlist();
    const reader = await person({ push: true });
    await follow(reader.id, list.id);
    const item = await lesson(list.id, 'Урок без плейлиста');
    await db
      .delete(schema.collectionItems)
      .where(eq(schema.collectionItems.contentItemId, item.id));
    clock = evening();
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0 });
    await db
      .insert(schema.collectionItems)
      .values({ collectionId: list.id, contentItemId: item.id, position: 1 });
    clock = new Date(clock.getTime() + DAY);
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 1, pushes: 1 });
  });

  it('тест пора повторить — напоминание один раз за срок', async () => {
    const quizzes = createQuizzes({ db });
    const created = await quizzes.create(
      teacher,
      {
        title: 'Тест по уроку 3',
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
      { publish: true },
    );
    if (!created.ok) throw new Error('quiz');
    const reader = await person({ push: true });
    const take = await quizzes.forTaking(reader.actor, created.id);
    const q = take!.questions[0]!;
    const r = await quizzes.submit(reader.actor, created.id, [
      { questionId: q.id, optionIds: [q.options[0]!.id] },
    ]);
    expect(r.ok).toBe(true);
    clock = evening();
    // попытка была накануне вечера сводки: срок повторения — сегодня
    const yesterday = dateIn(ZONE, new Date(clock.getTime() - DAY));
    await db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE quiz_attempts DISABLE TRIGGER quiz_attempts_guard`);
      await tx
        .update(schema.quizAttempts)
        .set({ createdAt: zonedTime(ZONE, yesterday, '12:00') })
        .where(eq(schema.quizAttempts.userId, reader.id));
      await tx.execute(sql`ALTER TABLE quiz_attempts ENABLE TRIGGER quiz_attempts_guard`);
    });
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 1, pushes: 1 });
    expect(opened(pushed[0]!)).toMatchObject({
      title: 'Пора повторить тест',
      body: 'Тест по уроку 3',
      url: `/tests/${created.id}`,
    });
    // и после перезапуска — не второй раз
    pushed = [];
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0 });
    expect(pushed).toEqual([]);
    // модуль «Тесты» выключен — не напоминаем
    await db.delete(schema.reviewReminders);
    await db.insert(schema.featureFlags).values({ key: 'quizzes', enabled: false });
    expect(await dispatcher().runOnce()).toMatchObject({ digests: 0 });
  });
});

describe('уведомление о записи «Новостей»', () => {
  it('письмо и push — по тексту, о котором сообщил преподаватель; правка после — не уходит', async () => {
    const reader = await person({ push: true, mail: true });
    const id = await notified();
    const edit = {
      kind: 'announcement' as const,
      title: 'Урок в пятницу переносится на субботу',
      body: 'Встречаемся в субботу\nв то же время.',
      link: 'https://example.org/other',
      startsOn: null,
      startsTime: null,
      platform: null,
    };
    // правка (любой роли) после «Сообщить» рассылку не меняет
    await posts().update({ userId: teacher.userId, role: 'assistant' }, id, edit);
    expect(await dispatcher().runOnce()).toMatchObject({ delivered: 1, pushes: 1, emails: 1 });
    expect(opened(pushed[0]!)).toEqual({
      title: 'Урок в пятницу переносится',
      body: 'Встречаемся в субботу в то же время.',
      url: `/news/${id}`,
      tag: `news-${id}`,
      icon: '/site/demo/icon-192.png',
    });
    expect(sent[0]).toMatchObject({ to: reader.email, subject: 'Урок в пятницу переносится' });
    expect(sent[0]!.text).toContain('Ссылка: https://t.me/example_channel/5');
    expect(sent[0]!.text).not.toContain('example.org');
    expect(sent[0]!.text).toContain(`На сайте: ${APP}/news/${id}`);
    // преподаватель сообщает об изменениях: новый текст, с пометкой и заново со звуком
    expect((await posts().notify(teacher, id, await version(id))).ok).toBe(true);
    pushed = [];
    sent = [];
    expect(await dispatcher().runOnce()).toMatchObject({ delivered: 1, pushes: 1, emails: 1 });
    expect(opened(pushed[0]!)).toEqual({
      title: 'Изменения: Урок в пятницу переносится на субботу',
      body: 'Встречаемся в субботу в то же время.',
      url: `/news/${id}`,
      tag: `news-${id}`,
      renotify: true,
      icon: '/site/demo/icon-192.png',
    });
    expect(sent[0]!.subject).toBe('Изменения: Урок в пятницу переносится на субботу');
    expect(sent[0]!.text).toContain('Изменения в записи:');
    expect(sent[0]!.text).toContain('Ссылка: https://example.org/other');
  });

  it('эфир: когда и где — по времени сайта; идёт сейчас — срочно', async () => {
    await person({ push: true, mail: true });
    const day = dateIn(ZONE, new Date(clock.getTime() + DAY));
    const id = await notified({
      kind: 'live',
      title: 'Вопросы и ответы',
      body: '',
      link: null,
      startsOn: day,
      startsTime: '19:30',
      platform: 'zoom',
    });
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1, emails: 1 });
    const message = opened(pushed[0]!);
    expect(message.body).toMatch(/^\d{1,2} [а-я]+ в 19:30 \(Москва\) · Zoom$/);
    expect(sent[0]!.subject).toBe('Эфир: Вопросы и ответы');
    expect(sent[0]!.text).toContain('Ссылка на эфир появится на сайте ближе к началу.');
    // эфир начался: «мы в эфире» — с высокой срочностью
    await posts().update(teacher, id, {
      kind: 'live',
      title: 'Вопросы и ответы',
      body: '',
      link: 'https://zoom.us/j/123',
      startsOn: day,
      startsTime: '19:30',
      platform: 'zoom',
    });
    clock = new Date(zonedTime(ZONE, day, '19:40').getTime());
    expect((await posts().notify(teacher, id, await version(id))).ok).toBe(true);
    pushed = [];
    sent = [];
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1 });
    expect(opened(pushed[0]!)).toMatchObject({
      title: 'Изменения: Вопросы и ответы',
      body: 'Эфир идёт · Zoom',
      renotify: true,
    });
    expect(pushed[0]!.headers.Urgency).toBe('high');
    expect(sent[0]!.subject).toBe('Изменения: Вопросы и ответы');
    expect(sent[0]!.text).toContain('Эфир уже идёт.');
    expect(sent[0]!.text).toContain('Ссылка на эфир: https://zoom.us/j/123');
  });

  it('сбой службы push — повтор только push; письмо второй раз не уходит', async () => {
    await person({ push: true, mail: true });
    await notified();
    pushStatus = [503];
    // письмо отмечено сразу, ещё до push: сбой посреди push его не повторит
    let markedBeforePush: boolean | undefined;
    onPush = async () => {
      markedBeforePush = (await pending())[0]?.emailDone;
    };
    expect(await dispatcher().runOnce()).toMatchObject({ emails: 1, pushes: 0, retried: 1 });
    expect(markedBeforePush).toBe(true);
    const [job] = await pending();
    expect(job).toMatchObject({
      emailDone: true,
      pushDone: false,
      pushedTo: [],
      attempts: 1,
      leaseUntil: null,
    });
    // повтор одного push — не «почта не работает»
    expect(await dispatcher().retrying()).toBe(0);
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000 + 1000);
    expect(await dispatcher().runOnce()).toMatchObject({ emails: 0, pushes: 1, delivered: 1 });
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(await pending()).toEqual([]);
  });

  it('повтор push — только в браузеры, куда он не дошёл', async () => {
    const reader = await person({ push: 2 });
    await notified();
    pushStatus = [201, 503];
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1, retried: 1 });
    const first = pushed.map((p) => p.url);
    expect([...first].sort()).toEqual([...reader.endpoints].sort());
    const [job] = await pending();
    expect(job!.pushedTo).toHaveLength(1);
    pushed = [];
    clock = new Date(clock.getTime() + RETRY_MINUTES[0] * 60_000 + 1000);
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1, delivered: 1 });
    // дошедший в первый раз браузер второй раз не получает
    expect(pushed.map((p) => p.url)).toEqual([first[1]]);
    expect(await pending()).toEqual([]);
  });

  it('отказ службы push (401, 403) — подписка остаётся; неделя отказов — удаляется', async () => {
    const reader = await person({ push: true });
    await notified();
    pushStatus = [403];
    expect(await dispatcher().runOnce()).toMatchObject({ refused: 1, gone: 0, retried: 0 });
    const subscription = () =>
      db
        .select()
        .from(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.userId, reader.id));
    const [refusedOnce] = await subscription();
    expect(refusedOnce!.failingSince).toEqual(clock);
    // доставка — и отказов как не было
    await notified({ title: 'Вторая запись' });
    expect(await dispatcher().runOnce()).toMatchObject({ pushes: 1 });
    expect((await subscription())[0]!.failingSince).toBeNull();
    // отказы неделю подряд — подписка больше не работает (например, сменили ключи)
    await notified({ title: 'Третья запись' });
    pushStatus = [401];
    expect(await dispatcher().runOnce()).toMatchObject({ refused: 1, gone: 0 });
    await db
      .update(schema.pushSubscriptions)
      .set({ failingSince: new Date(clock.getTime() - 8 * DAY) })
      .where(eq(schema.pushSubscriptions.userId, reader.id));
    await notified({ title: 'Четвёртая запись' });
    pushStatus = [401];
    expect(await dispatcher().runOnce()).toMatchObject({ refused: 1, gone: 1 });
    expect(await subscription()).toEqual([]);
  });

  it('задание, которое уже не наше (срок захвата сменился), не отправляется', async () => {
    const readers = [];
    for (let i = 0; i < 6; i += 1) readers.push(await person({ push: true }));
    await notified();
    // пока идут первые пять, другой обработчик забирает всё, что ещё ждёт
    onPush = async () => {
      await db
        .update(schema.notificationJobs)
        .set({ leaseUntil: new Date(clock.getTime() + 3_600_000) });
    };
    await dispatcher().runOnce();
    // начатые до этого дошли, а начатые после — уже не наши: их не отправляем
    expect(pushed.length).toBeGreaterThanOrEqual(1);
    expect(pushed.length).toBeLessThan(6);
    // и не удаляем: все задания остались за другим обработчиком
    expect(await pending()).toHaveLength(6);
  });

  it('подписки, которой больше нет, — удаляется; чужой адрес не вызывается вовсе', async () => {
    const reader = await person({ push: true });
    await db.insert(schema.pushSubscriptions).values({
      userId: reader.id,
      endpoint: 'https://169.254.169.254/latest/meta-data',
      p256dh: browser().target.p256dh,
      auth: browser().target.auth,
    });
    await notified();
    pushStatus = [410];
    expect(await dispatcher().runOnce()).toMatchObject({ gone: 2, pushes: 0, retried: 0 });
    expect(pushed.map((p) => p.url)).not.toContain('https://169.254.169.254/latest/meta-data');
    expect(
      await db
        .select()
        .from(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.userId, reader.id)),
    ).toEqual([]);
  });

  it('тему выключили после «Сообщить» — не отправляется', async () => {
    const reader = await person({ push: true, mail: true });
    await notified();
    await db
      .update(schema.notificationSettings)
      .set({ news: false })
      .where(eq(schema.notificationSettings.userId, reader.id));
    expect(await dispatcher().runOnce()).toMatchObject({ skipped: 1, pushes: 0, emails: 0 });
    expect(await pending()).toEqual([]);
  });

  it('прошедший эфир и запоздавшее уведомление — не отправляются', async () => {
    await person({ push: true });
    const day = dateIn(ZONE, new Date(clock.getTime() + DAY));
    await notified({
      kind: 'live',
      title: 'Эфир',
      body: '',
      link: null,
      startsOn: day,
      startsTime: '10:00',
      platform: 'telegram',
    });
    clock = zonedTime(ZONE, day, '14:00');
    expect(await dispatcher().runOnce()).toMatchObject({ skipped: 1, pushes: 0 });
    await notified();
    clock = new Date(Date.now() + 3 * DAY);
    expect(await dispatcher().runOnce()).toMatchObject({ dropped: 1, pushes: 0 });
  });

  it('ящика нет — письмо снимается без повтора и сбоем почты не считается', async () => {
    const bad = await person({ mail: true });
    const good = await person({ mail: true });
    await notified();
    mailer.send.mockImplementation(async (m: MailMessage) => {
      if (m.to === bad.email) throw noSuchBox();
      sent.push(m);
    });
    const d = dispatcher();
    expect(await d.runOnce()).toMatchObject({ rejected: 1, emails: 1, retried: 0 });
    expect(await d.retrying()).toBe(0);
    expect(sent.map((m) => m.to)).toEqual([good.email]);
    expect(await pending()).toEqual([]);
  });

  it('почта отвергает всех подряд — это сбой у нас: письма ждут повтора', async () => {
    for (let i = 0; i < 5; i += 1) await person({ mail: true });
    await notified();
    mailer.send.mockImplementation(async () => {
      throw noSuchBox();
    });
    expect(await dispatcher().runOnce()).toMatchObject({ rejected: 3, emails: 0, retried: 2 });
  });

  it('повторы кончаются: уведомление снимается', async () => {
    await person({ mail: true });
    await notified();
    mailFails = 100;
    for (const minutes of RETRY_MINUTES) {
      expect(await dispatcher().runOnce()).toMatchObject({ retried: 1 });
      // письмо ждёт повтора — кабинет скажет, что почта не работает
      expect(await dispatcher().retrying()).toBe(1);
      clock = new Date(clock.getTime() + minutes * 60_000 + 1000);
    }
    expect(await dispatcher().runOnce()).toMatchObject({ dropped: 1 });
    expect(await pending()).toEqual([]);
  });

  it('без ключей VAPID — только письма; без почты и push — некуда', async () => {
    await person({ push: true });
    const mail = await person({ push: true, mail: true });
    await notified();
    expect(await dispatcher(false).runOnce()).toMatchObject({ emails: 1, pushes: 0, skipped: 1 });
    expect(sent.map((m) => m.to)).toEqual([mail.email]);
    expect(pushed).toEqual([]);
  });
});

describe('тексты', () => {
  it('отрывок для push — одной строкой и не длиннее предела', () => {
    expect(excerpt('  Первая строка\n\nвторая  ')).toBe('Первая строка вторая');
    const long = excerpt('я'.repeat(500), 140);
    expect([...long]).toHaveLength(140);
    expect(long.endsWith('…')).toBe(true);
  });
});
