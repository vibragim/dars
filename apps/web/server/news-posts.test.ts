import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { ROLES, type Role } from '@it/shared';
import { startTestDb } from '../test/db';
import { dateIn, zonedTime } from '@/lib/zone-time';
import {
  cleanLink,
  createNewsPosts,
  LIVE_WINDOW_MS,
  NEWS_LIMITS,
  newsActor,
  TEAM_PAGE_SIZE,
  type NewsActor,
  type NewsInput,
  type NewsPosts,
} from './news-posts';

/**
 * Записи «Новостей» (ADR 0020): объявления и анонсы эфиров. Права по матрице:
 * announcement.publish — teacher, editor, assistant (создают, правят, публикуют,
 * удаляют); notify.broadcast — только teacher. Уведомление встаёт в очередь
 * только тем, у кого оно включено и есть куда его доставить.
 */

const ZONE = 'Europe/Moscow';
const DAY = 86_400_000;

let db: Database;
let stop: () => Promise<void>;
let clock: Date;
let service: NewsPosts;
const people = new Map<Role, NewsActor>();

const SIGNED_IN = ['teacher', 'admin', 'editor', 'moderator', 'assistant', 'listener'] as const;
const PUBLISHERS: Role[] = ['teacher', 'editor', 'assistant'];
const as = (role: Role): NewsActor =>
  people.get(role) ?? { userId: '00000000-0000-4000-8000-000000000000', role };

let serial = 0;

/** Человек с почтой, push и своими настройками — для проверки, кому уйдёт уведомление. */
async function person(
  opts: {
    role?: Exclude<Role, 'guest'>;
    email?: 'verified' | 'unverified';
    push?: boolean;
    settings?: Partial<typeof schema.notificationSettings.$inferInsert>;
    status?: 'active' | 'blocked';
    deleted?: boolean;
  } = {},
): Promise<string> {
  const [u] = await db
    .insert(schema.users)
    .values({
      role: opts.role ?? 'listener',
      status: opts.status ?? 'active',
      deletedAt: opts.deleted ? new Date() : null,
    })
    .returning({ id: schema.users.id });
  const id = u!.id;
  serial += 1;
  if (opts.email) {
    const email = `reader${serial}@example.test`;
    await db.insert(schema.authIdentities).values({
      userId: id,
      provider: 'email',
      subject: email,
      email,
      emailVerifiedAt: opts.email === 'verified' ? new Date() : null,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
    });
  }
  if (opts.push) {
    await db.insert(schema.pushSubscriptions).values({
      userId: id,
      endpoint: `https://fcm.googleapis.com/fcm/send/device-${serial}`,
      p256dh: 'B'.repeat(87),
      auth: 'A'.repeat(22),
    });
  }
  if (opts.settings) {
    await db.insert(schema.notificationSettings).values({ userId: id, ...opts.settings });
  }
  return id;
}

const tomorrow = () => dateIn(ZONE, new Date(clock.getTime() + DAY));
const inDays = (days: number) => dateIn(ZONE, new Date(clock.getTime() + days * DAY));

const announcement = (over: Partial<NewsInput> = {}): NewsInput => ({
  kind: 'announcement',
  title: 'Урок в пятницу переносится',
  body: 'Встречаемся в субботу в то же время.',
  link: null,
  startsOn: null,
  startsTime: null,
  platform: null,
  ...over,
});

const live = (over: Partial<NewsInput> = {}): NewsInput => ({
  kind: 'live',
  title: 'Эфир: вопросы и ответы',
  body: '',
  link: 'https://t.me/example_channel',
  startsOn: tomorrow(),
  startsTime: '19:30',
  platform: 'telegram',
  ...over,
});

async function created(input: NewsInput = announcement(), by: Role = 'teacher') {
  const r = await service.create(as(by), input, { publish: false, notify: false });
  if (!r.ok) throw new Error(`create failed: ${JSON.stringify(r)}`);
  return r.id;
}

/** Версия, которую видит публикующий: с ней он и публикует. */
async function version(id: string): Promise<Date> {
  const post = await service.teamGet(as('teacher'), id);
  return new Date(post!.version);
}

async function published(input: NewsInput = announcement()) {
  const id = await created(input);
  const r = await service.publish(as('teacher'), id, await version(id));
  if (!r.ok) throw new Error(`publish failed: ${r.error}`);
  return id;
}

async function jobs(newsId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: schema.notificationJobs.userId })
    .from(schema.notificationJobs)
    .where(eq(schema.notificationJobs.newsId, newsId));
  return rows.map((r) => r.userId).sort();
}

async function flag(key: 'news' | 'live', enabled: boolean) {
  await db
    .insert(schema.featureFlags)
    .values({ key, enabled })
    .onConflictDoUpdate({ target: schema.featureFlags.key, set: { enabled } });
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  for (const role of SIGNED_IN) {
    people.set(role, { userId: await person({ role }), role });
  }
  await db.insert(schema.siteSettings).values({ key: 'site.time_zone', value: ZONE });
});
afterAll(async () => stop?.());

beforeEach(async () => {
  clock = new Date();
  service = createNewsPosts({ db, now: () => clock });
  // каждый тест — с чистого листа: ни записей, ни подписок, ни очереди
  await db.execute(sql`DELETE FROM news_posts`);
  await db.execute(sql`DELETE FROM notification_jobs`);
  await db.execute(sql`DELETE FROM push_subscriptions`);
  await db.execute(sql`DELETE FROM notification_settings`);
  await db.execute(sql`DELETE FROM feature_flags WHERE key IN ('news', 'live')`);
});

describe('права по матрице', () => {
  it('создают teacher, editor и assistant; остальные — нет', async () => {
    for (const role of ROLES) {
      const r = await service.create(as(role), announcement(), { publish: false, notify: false });
      expect([role, r.ok]).toEqual([role, PUBLISHERS.includes(role)]);
      if (!r.ok) expect(r).toEqual({ ok: false, error: 'forbidden' });
    }
  });

  it('править, публиковать, снимать и удалять могут только они же', async () => {
    for (const role of ROLES) {
      const id = await created();
      const allowed = PUBLISHERS.includes(role);
      const edit = await service.update(as(role), id, announcement({ title: `Правка ${role}` }));
      expect([role, edit.ok]).toEqual([role, allowed]);
      const pub = await service.publish(as(role), id, await version(id));
      expect([role, pub.ok]).toEqual([role, allowed]);
      if (!allowed) {
        await service.publish(as('teacher'), id, await version(id));
        for (const action of [service.unpublish(as(role), id), service.remove(as(role), id)]) {
          expect(await action).toEqual({ ok: false, error: 'forbidden' });
        }
        expect(await service.teamGet(as(role), id)).toBeNull();
        expect(await service.teamList(as(role), { page: 1 })).toBeNull();
        expect(await service.draftCount(as(role))).toBe(0);
      } else {
        expect(await service.unpublish(as(role), id)).toEqual({ ok: true });
        expect(await service.remove(as(role), id)).toEqual({ ok: true });
        expect(await service.teamGet(as('teacher'), id)).toBeNull();
      }
    }
  });

  it('сообщить подписчикам может только преподаватель', async () => {
    const id = await published();
    for (const role of ROLES.filter((r) => r !== 'teacher')) {
      expect(await service.notify(as(role), id, await version(id))).toEqual({
        ok: false,
        error: 'forbidden',
      });
      expect(await service.audience(as(role))).toBeNull();
      // и сразу при создании — тоже нет
      const r = await service.create(as(role), announcement(), { publish: true, notify: true });
      expect(r).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 0,
    });
    expect(await service.audience(as('teacher'))).toBe(0);
  });

  it('сообщить можно только вместе с публикацией', async () => {
    const r = await service.create(as('teacher'), announcement(), { publish: false, notify: true });
    expect(r).toEqual({ ok: false, error: 'forbidden' });
  });

  it('член команды без кода из приложения действует как слушатель', () => {
    const user = { userId: 'u', role: 'teacher', mfaSatisfied: false } as const;
    expect(newsActor(user as never)).toEqual({ userId: 'u', role: 'listener' });
  });
});

describe('публикация', () => {
  it('черновик не виден; опубликованная запись видна; снятая — снова нет', async () => {
    const id = await created();
    expect(await service.views([id])).toEqual([]);
    expect(await service.get(id)).toBeNull();
    expect(await service.publish(as('editor'), id, await version(id))).toEqual({ ok: true });
    const view = await service.get(id);
    expect(view).toMatchObject({
      id,
      kind: 'announcement',
      title: 'Урок в пятницу переносится',
      body: 'Встречаемся в субботу в то же время.',
      live: null,
    });
    expect(view!.publishedAt).toBeInstanceOf(Date);
    expect(await service.unpublish(as('assistant'), id)).toEqual({ ok: true });
    expect(await service.get(id)).toBeNull();
  });

  it('публикуется то, что видел публикующий', async () => {
    const id = await created();
    const seen = await version(id);
    expect(await service.update(as('assistant'), id, announcement({ title: 'Другое' }))).toEqual({
      ok: true,
    });
    expect(await service.publish(as('teacher'), id, seen)).toEqual({ ok: false, error: 'changed' });
    expect(await service.publish(as('teacher'), id, await version(id))).toEqual({ ok: true });
    // уже опубликована — повтор ничего не ломает
    expect(await service.publish(as('teacher'), id, seen)).toEqual({ ok: true });
  });

  it('сохранить и сразу опубликовать черновик', async () => {
    const id = await created();
    const r = await service.update(as('editor'), id, announcement({ title: 'Готово' }), {
      publish: true,
    });
    expect(r).toEqual({ ok: true });
    expect(await service.get(id)).toMatchObject({ title: 'Готово' });
  });

  it('анонс прошедшего эфира на сайт не выходит', async () => {
    const id = await created(live());
    clock = new Date(clock.getTime() + 3 * DAY);
    expect(await service.publish(as('teacher'), id, await version(id))).toEqual({
      ok: false,
      error: 'past',
    });
  });

  it('сразу на сайт и сообщить подписчикам — одним действием', async () => {
    const reader = await person({ push: true });
    const r = await service.create(as('teacher'), live(), { publish: true, notify: true });
    expect(r).toMatchObject({ ok: true, recipients: 1 });
    if (!r.ok) return;
    expect(await jobs(r.id)).toEqual([reader]);
    const post = await service.teamGet(as('teacher'), r.id);
    expect(post).toMatchObject({ status: 'published', noticeState: 'current' });
    expect(post!.notifiedAt).toBeInstanceOf(Date);
  });

  it('выключенные «Новости» скрывают всё; выключенные «Эфиры» — только эфиры', async () => {
    const note = await published();
    const stream = await published(live());
    await flag('news', false);
    expect(await service.views([note, stream])).toEqual([]);
    expect(await service.upcoming()).toEqual([]);
    expect(
      await service.create(as('teacher'), announcement(), { publish: false, notify: false }),
    ).toEqual({
      ok: false,
      error: 'module_off',
    });
    await flag('news', true);
    await flag('live', false);
    expect((await service.views([note, stream])).map((v) => v.id)).toEqual([note]);
    expect(await service.upcoming()).toEqual([]);
    expect(await service.create(as('teacher'), live(), { publish: false, notify: false })).toEqual({
      ok: false,
      error: 'module_off',
    });
    expect(await service.notify(as('teacher'), stream, await version(stream))).toEqual({
      ok: false,
      error: 'module_off',
    });
    expect(await service.modules()).toEqual({ news: true, live: false });
  });
});

describe('проверка полей', () => {
  it.each([
    [{ title: '   ' }, 'title', 'empty'],
    [{ title: 'я'.repeat(NEWS_LIMITS.title + 1) }, 'title', 'too_long'],
    [{ body: '  \n ' }, 'body', 'empty'],
    [{ body: 'я'.repeat(NEWS_LIMITS.body + 1) }, 'body', 'too_long'],
    [{ link: 't.me/example' }, 'link', 'not_https'],
    [{ link: 'просто текст' }, 'link', 'bad_link'],
    [{ link: 'http://t.me/example' }, 'link', 'not_https'],
  ] as const)('объявление %j — ошибка в поле %s (%s)', async (over, field, reason) => {
    const r = await service.create(as('teacher'), announcement(over), {
      publish: false,
      notify: false,
    });
    expect(r).toEqual({ ok: false, error: 'invalid', field, reason });
  });

  it('у анонса эфира текст не обязателен, а название и пробелы чистятся', async () => {
    const id = await created(live({ title: '  Эфир   в пятницу ', body: '' }));
    expect(await service.teamGet(as('teacher'), id)).toMatchObject({
      title: 'Эфир в пятницу',
      body: '',
    });
  });

  it('ссылка — только https, без пробелов, логина и пароля', () => {
    expect(cleanLink(null)).toEqual({ ok: true, link: null });
    expect(cleanLink('  ')).toEqual({ ok: true, link: null });
    expect(cleanLink(' https://t.me/example ')).toEqual({ ok: true, link: 'https://t.me/example' });
    expect(cleanLink('https://zoom.us/j/123?pwd=abc')).toEqual({
      ok: true,
      link: 'https://zoom.us/j/123?pwd=abc',
    });
    for (const [link, reason] of [
      // без https:// в начале — подсказка, что дописать
      ['t.me/example', 'not_https'],
      ['www.youtube.com/live/abc', 'not_https'],
      ['zoom', 'bad_link'],
      ['https://t.me/a b', 'bad_link'],
      ['https://user:secret@t.me/x', 'bad_link'],
      ['https://localhost/x', 'bad_link'],
      ['http://t.me/example', 'not_https'],
      ['javascript:alert(1)', 'not_https'],
      [`https://t.me/${'a'.repeat(NEWS_LIMITS.link)}`, 'too_long'],
    ] as const) {
      expect([link, cleanLink(link)]).toEqual([link, { ok: false, reason }]);
    }
  });

  it.each([
    [{ platform: null }, 'platform', 'empty'],
    [{ platform: 'tiktok' as never }, 'platform', 'empty'],
    [{ startsOn: null }, 'startsOn', 'empty'],
    [{ startsOn: '2027-02-30' }, 'startsOn', 'bad_date'],
    [{ startsTime: null }, 'startsTime', 'empty'],
    [{ startsTime: '25:00' }, 'startsTime', 'bad_time'],
    [{ startsTime: '7:30' }, 'startsTime', 'bad_time'],
  ] as const)('эфир %j — ошибка в поле %s (%s)', async (over, field, reason) => {
    const r = await service.create(as('teacher'), live(over), { publish: false, notify: false });
    expect(r).toEqual({ ok: false, error: 'invalid', field, reason });
  });

  it('эфир не назначить в прошлом и дальше чем через год', async () => {
    const past = await service.create(as('teacher'), live({ startsOn: inDays(-1) }), {
      publish: false,
      notify: false,
    });
    expect(past).toEqual({ ok: false, error: 'invalid', field: 'startsTime', reason: 'past' });
    const far = await service.create(
      as('teacher'),
      live({ startsOn: inDays(NEWS_LIMITS.maxDays + 2) }),
      { publish: false, notify: false },
    );
    expect(far).toEqual({ ok: false, error: 'invalid', field: 'startsOn', reason: 'too_far' });
  });

  it('время эфира — по поясу сайта, в форме правки — те же день и время', async () => {
    const id = await created(live({ startsOn: tomorrow(), startsTime: '19:30' }));
    const post = await service.teamGet(as('teacher'), id);
    expect(post!.startsAt).toEqual(zonedTime(ZONE, tomorrow(), '19:30'));
    // Москва — UTC+3: 19:30 по времени сайта — это 16:30 UTC
    expect(post!.startsAt!.toISOString().slice(11, 16)).toBe('16:30');
    expect([post!.startsOn, post!.startsTime]).toEqual([tomorrow(), '19:30']);
    expect(post!.live).toBe('upcoming');
  });

  it('прошедший эфир можно поправить, не трогая время: ссылку на запись', async () => {
    const id = await published(live());
    const old = await service.teamGet(as('teacher'), id);
    clock = new Date(clock.getTime() + 3 * DAY);
    const keep = live({
      startsOn: old!.startsOn,
      startsTime: old!.startsTime,
      link: 'https://t.me/example_channel/42',
    });
    expect(await service.update(as('editor'), id, keep)).toEqual({ ok: true });
    expect(await service.get(id)).toMatchObject({
      link: 'https://t.me/example_channel/42',
      live: 'past',
    });
    // а новое время в прошлом — нельзя
    const moved = await service.update(as('editor'), id, { ...keep, startsTime: '08:00' });
    expect(moved).toEqual({ ok: false, error: 'invalid', field: 'startsTime', reason: 'past' });
  });

  it('«Сохранить и опубликовать» прошедший эфир: отказ, и правка не сохраняется', async () => {
    const id = await created(live());
    const post = await service.teamGet(as('teacher'), id);
    clock = new Date(post!.startsAt!.getTime() + LIVE_WINDOW_MS + 60_000);
    const r = await service.update(
      as('editor'),
      id,
      live({ title: 'Новое название', startsOn: post!.startsOn }),
      { publish: true },
    );
    expect(r).toEqual({ ok: false, error: 'past' });
    expect(await service.teamGet(as('teacher'), id)).toMatchObject({
      title: 'Эфир: вопросы и ответы',
      status: 'draft',
    });
    const updates = await db
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(
        sql`${schema.auditLog.entityId} = ${id} AND ${schema.auditLog.action} = 'news.update'`,
      );
    expect(updates).toEqual([]);
  });

  it('вид записи при правке не меняется', async () => {
    const id = await created();
    expect(await service.update(as('teacher'), id, live())).toEqual({ ok: false, error: 'kind' });
  });

  it('чужой или кривой id — «не найдено»', async () => {
    for (const id of ['не-uuid', '00000000-0000-4000-8000-000000000001']) {
      expect(await service.update(as('teacher'), id, announcement())).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect(await service.publish(as('teacher'), id, new Date())).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect(await service.notify(as('teacher'), id, new Date())).toEqual({
        ok: false,
        error: 'not_found',
      });
      expect(await service.remove(as('teacher'), id)).toEqual({ ok: false, error: 'not_found' });
      expect(await service.get(id)).toBeNull();
    }
  });
});

describe('сообщить подписчикам', () => {
  it('в очередь встают только те, у кого уведомление включено и есть куда его доставить', async () => {
    const pushOnly = await person({ push: true });
    const mailOn = await person({ email: 'verified', settings: { email: true } });
    const both = await person({ email: 'verified', push: true, settings: { email: true } });
    await person({ email: 'unverified', settings: { email: true } });
    await person({ email: 'verified' }); // письма не включал, push нет
    await person({ push: true, settings: { news: false } });
    await person({ push: true, status: 'blocked' });
    await person({ push: true, deleted: true });
    const id = await published(live());
    expect(await service.audience(as('teacher'))).toBe(3);
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 3,
    });
    expect(await jobs(id)).toEqual([pushOnly, mailOn, both].sort());
  });

  it('ещё раз — только после правки; черновик и прошедший эфир — нет', async () => {
    const reader = await person({ push: true });
    const id = await created(live());
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: false,
      error: 'draft',
    });
    await service.publish(as('teacher'), id, await version(id));
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 1,
    });
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: false,
      error: 'already',
    });
    expect((await service.teamGet(as('teacher'), id))!.noticeState).toBe('current');
    const post = await service.teamGet(as('teacher'), id);
    // правка, после которой текст тот же, — не изменение
    await service.update(as('editor'), id, live({ startsOn: post!.startsOn }));
    expect((await service.teamGet(as('teacher'), id))!.noticeState).toBe('current');
    await service.update(
      as('editor'),
      id,
      live({ startsOn: post!.startsOn, startsTime: '20:00', link: null }),
    );
    expect((await service.teamGet(as('teacher'), id))!.noticeState).toBe('changed');
    // задание ещё в пути (письмо ушло, push ждёт повтора) — новое уведомление
    // начинает его заново: человек получит и новый текст, и в каждый канал
    await db
      .update(schema.notificationJobs)
      .set({
        emailDone: true,
        attempts: 3,
        pushedTo: ['00000000-0000-4000-8000-000000000001'],
        leaseUntil: new Date(clock.getTime() + 60_000),
        nextAttemptAt: new Date(clock.getTime() + 3_600_000),
      })
      .where(eq(schema.notificationJobs.newsId, id));
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 1,
    });
    expect(await jobs(id)).toEqual([reader]);
    const [again] = await db
      .select()
      .from(schema.notificationJobs)
      .where(eq(schema.notificationJobs.newsId, id));
    expect(again).toMatchObject({
      emailDone: false,
      pushDone: false,
      attempts: 0,
      pushedTo: [],
      leaseUntil: null,
    });
    expect(again!.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    await service.update(as('editor'), id, live({ startsOn: post!.startsOn, startsTime: '20:30' }));
    clock = new Date(clock.getTime() + 3 * DAY);
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: false,
      error: 'past',
    });
  });

  it('эфир, который идёт сейчас, — можно: «мы в эфире»', async () => {
    await person({ push: true });
    const id = await published(live());
    const post = await service.teamGet(as('teacher'), id);
    clock = new Date(post!.startsAt!.getTime() + LIVE_WINDOW_MS / 2);
    expect((await service.get(id))!.live).toBe('now');
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 1,
    });
  });

  it('снятие с публикации и удаление убирают ещё не отправленные уведомления', async () => {
    await person({ push: true });
    await person({ push: true });
    const id = await published();
    await service.notify(as('teacher'), id, await version(id));
    expect(await jobs(id)).toHaveLength(2);
    await service.unpublish(as('editor'), id);
    expect(await jobs(id)).toEqual([]);
    await service.publish(as('teacher'), id, await version(id));
    // снова на сайте: часть подписчиков могла ничего не получить — сообщить можно заново
    expect((await service.teamGet(as('teacher'), id))!.noticeState).toBe('republished');
    expect(await service.notify(as('teacher'), id, await version(id))).toEqual({
      ok: true,
      recipients: 2,
    });
    expect((await service.teamGet(as('teacher'), id))!.noticeState).toBe('current');
    await service.remove(as('assistant'), id);
    expect(await jobs(id)).toEqual([]);
  });
});

describe('рассылается то, что видел преподаватель', () => {
  it('запись поправили, пока он смотрел: ничего не уходит, со свежей версией — уходит', async () => {
    await person({ push: true });
    const id = await published();
    const seen = await version(id);
    await service.update(as('assistant'), id, announcement({ body: 'Другой текст.' }));
    expect(await service.notify(as('teacher'), id, seen)).toEqual({ ok: false, error: 'changed' });
    expect(await jobs(id)).toEqual([]);
    expect((await service.teamGet(as('teacher'), id))!.notifiedAt).toBeNull();
    expect((await service.notify(as('teacher'), id, await version(id))).ok).toBe(true);
  });

  it('правка черновика, публикация и рассылка — одно действие; повтор второй раз не шлёт', async () => {
    const reader = await person({ push: true });
    const id = await created();
    const seen = await version(id);
    const text = announcement({ body: 'Окончательный текст.' });
    const opts = { publish: true, notify: true, seen };
    expect(await service.update(as('teacher'), id, text, opts)).toEqual({
      ok: true,
      recipients: 1,
    });
    expect(await jobs(id)).toEqual([reader]);
    const post = await service.teamGet(as('teacher'), id);
    expect(post).toMatchObject({ status: 'published', noticeState: 'current' });
    // ответ не дошёл, форма отправлена ещё раз
    await db.delete(schema.notificationJobs).where(eq(schema.notificationJobs.newsId, id));
    expect(await service.update(as('teacher'), id, text, opts)).toEqual({
      ok: true,
      recipients: 1,
    });
    expect(await jobs(id)).toEqual([]);
  });

  it('сообщить при правке может только преподаватель и только вместе с публикацией', async () => {
    await person({ push: true });
    const id = await created();
    for (const role of ROLES.filter((r) => r !== 'teacher')) {
      expect(
        await service.update(as(role), id, announcement(), { publish: true, notify: true }),
      ).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(await service.update(as('teacher'), id, announcement(), { notify: true })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect((await service.teamGet(as('teacher'), id))!.status).toBe('draft');
    expect(await jobs(id)).toEqual([]);
  });
});

describe('журнал действий', () => {
  it('кто что сделал — без текстов записи', async () => {
    await person({ push: true });
    const r = await service.create(as('assistant'), announcement(), {
      publish: false,
      notify: false,
    });
    if (!r.ok) throw new Error('create failed');
    await service.update(as('editor'), r.id, announcement({ body: 'Секретная правка текста' }));
    await service.publish(as('editor'), r.id, await version(r.id));
    // повторное «Опубликовать» уже опубликованной — не публикация: в журнал не идёт
    expect(await service.publish(as('assistant'), r.id, await version(r.id))).toEqual({ ok: true });
    await service.notify(as('teacher'), r.id, await version(r.id));
    await service.unpublish(as('teacher'), r.id);
    await service.remove(as('teacher'), r.id);
    const rows = await db
      .select({
        action: schema.auditLog.action,
        actorId: schema.auditLog.actorId,
        before: schema.auditLog.before,
        after: schema.auditLog.after,
      })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, r.id))
      .orderBy(schema.auditLog.id);
    expect(rows.map((x) => [x.action, x.actorId])).toEqual([
      ['news.create', as('assistant').userId],
      ['news.update', as('editor').userId],
      ['news.publish', as('editor').userId],
      ['news.notify', as('teacher').userId],
      ['news.unpublish', as('teacher').userId],
      ['news.delete', as('teacher').userId],
    ]);
    expect(rows[1]!.after).toEqual({ changed: ['body'] });
    expect(rows[3]!.after).toEqual({ recipients: 1 });
    expect(JSON.stringify(rows)).not.toContain('Секретная правка');
  });
});

describe('слушателю', () => {
  it('записи по id: только опубликованные, по порядку, без повторов, id в любом регистре', async () => {
    const a = await published(announcement({ title: 'Первая' }));
    const b = await published(announcement({ title: 'Вторая' }));
    const draft = await created();
    const views = await service.views([b, a, a.toUpperCase(), 'не-uuid', draft]);
    expect(views.map((v) => v.id)).toEqual([b, a]);
  });

  it('ближайшие эфиры: идёт сейчас и скоро, по времени начала; прошедшие — нет', async () => {
    const day = tomorrow();
    const early = await published(live({ startsOn: day, startsTime: '10:00' }));
    const later = await published(live({ startsOn: day, startsTime: '14:00' }));
    const next = await published(live({ startsOn: inDays(2), startsTime: '19:30' }));
    await created(live({ startsOn: day, startsTime: '15:00' })); // черновик
    clock = zonedTime(ZONE, day, '13:30');
    let up = await service.upcoming();
    expect(up.map((v) => [v.id, v.live])).toEqual([
      [later, 'upcoming'],
      [next, 'upcoming'],
    ]);
    clock = zonedTime(ZONE, day, '15:00');
    up = await service.upcoming();
    expect(up.map((v) => [v.id, v.live])).toEqual([
      [later, 'now'],
      [next, 'upcoming'],
    ]);
    expect((await service.get(early))!.live).toBe('past');
    expect(await service.upcoming(1)).toHaveLength(1);
  });
});

describe('кабинет', () => {
  it('список: черновики сверху, потом опубликованные, новые первыми; по страницам', async () => {
    const old = await published(announcement({ title: 'Старая' }));
    const fresh = await published(announcement({ title: 'Свежая' }));
    const draft = await created(announcement({ title: 'Черновик' }));
    const list = await service.teamList(as('assistant'), { page: 1 });
    expect(list!.items.map((i) => i.id)).toEqual([draft, fresh, old]);
    expect(list!.more).toBe(false);
    for (let i = 0; i < TEAM_PAGE_SIZE; i += 1) await created();
    expect((await service.teamList(as('teacher'), { page: 1 }))!.more).toBe(true);
    // на второй странице — самый старый черновик, за ним опубликованные
    const second = await service.teamList(as('teacher'), { page: 2 });
    expect(second!.items.map((i) => i.id)).toEqual([draft, fresh, old]);
    expect(await service.draftCount(as('editor'))).toBe(TEAM_PAGE_SIZE + 1);
  });

  it('«Сегодня» у преподавателя: опубликовали другие, а подписчикам не сообщали', async () => {
    const byAssistant = await created(announcement({ title: 'От помощника' }), 'assistant');
    const r1 = await service.publish(as('assistant'), byAssistant, await version(byAssistant));
    expect(r1.ok).toBe(true);
    const liveByEditor = await created(live(), 'editor');
    const r2 = await service.publish(as('editor'), liveByEditor, await version(liveByEditor));
    expect(r2.ok).toBe(true);
    await published(); // сам преподаватель решил не сообщать — не напоминаем
    await created(announcement(), 'assistant'); // черновик — не в счёт
    expect(await service.unnotifiedCount(as('teacher'))).toBe(2);
    // сообщить может только преподаватель — остальным напоминание ни к чему
    for (const role of ROLES.filter((r) => r !== 'teacher')) {
      expect(await service.unnotifiedCount(as(role))).toBe(0);
    }
    // сообщили — больше не напоминаем
    expect((await service.notify(as('teacher'), byAssistant, await version(byAssistant))).ok).toBe(
      true,
    );
    expect(await service.unnotifiedCount(as('teacher'))).toBe(1);
    // эфиры выключили — о его анонсе тоже
    await flag('live', false);
    expect(await service.unnotifiedCount(as('teacher'))).toBe(0);
    await flag('live', true);
    // эфир прошёл — сообщать поздно; объявлению больше недели — тоже
    const old = await created(announcement({ title: 'Старое' }), 'assistant');
    expect((await service.publish(as('assistant'), old, await version(old))).ok).toBe(true);
    expect(await service.unnotifiedCount(as('teacher'))).toBe(2);
    clock = new Date(clock.getTime() + 8 * DAY);
    expect(await service.unnotifiedCount(as('teacher'))).toBe(0);
  });
});

describe('повтор и чужая правка (ADR 0022)', () => {
  const key = randomUUID();

  it('повтор «опубликовать и сообщить» — та же запись, тот же счёт, без второго уведомления', async () => {
    const reader = await person({ push: true });
    const opts = { publish: true, notify: true, key };
    const first = await service.create(as('teacher'), announcement(), opts);
    expect(first).toEqual({ ok: true, id: key, recipients: 1 });
    // уведомление уже ушло, а ответ до браузера не дошёл
    await db.execute(sql`DELETE FROM notification_jobs`);
    expect(await service.create(as('teacher'), announcement(), opts)).toEqual(first);
    expect(await jobs(key)).toEqual([]);
    void reader;
    expect(await service.create(as('teacher'), announcement({ title: 'Другое' }), opts)).toEqual({
      ok: false,
      error: 'already_saved',
      id: key,
      published: true,
      same: false,
    });
    expect(
      await service.create(as('editor'), announcement(), { publish: true, notify: false, key }),
    ).toEqual({
      ok: false,
      error: 'key_taken',
    });
    expect(await db.$count(schema.newsPosts)).toBe(1);
  });

  it('чужую правку форма не затирает; повтор своей — не ошибка', async () => {
    const id = await published();
    const seen = await version(id);
    const mine = announcement({ body: 'Моя правка' });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(
      await service.update(as('teacher'), id, announcement({ body: 'Чужая' }), { seen }),
    ).toEqual({ ok: false, error: 'changed' });
    expect((await service.teamGet(as('teacher'), id))!.body).toBe('Моя правка');
  });
});
