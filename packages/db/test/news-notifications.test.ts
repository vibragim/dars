import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import {
  contentItems,
  lessonEvents,
  newsPosts,
  notificationJobs,
  pushSubscriptions,
  users,
} from '../src/schema';
import { startTestDb } from './setup-db';

/**
 * Правила «Новостей» и уведомлений в самой базе (ADR 0020): запись выходит на
 * сайт только от команды с правом публикации, сообщить подписчикам может только
 * преподаватель, время ставит база; о первом выходе урока база помнит сама.
 */

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
let assistant: string;
let moderator: string;
let listener: string;

type Role = 'teacher' | 'editor' | 'assistant' | 'moderator' | 'listener';

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  teacher = await createUser('teacher');
  editor = await createUser('editor');
  assistant = await createUser('assistant');
  moderator = await createUser('moderator');
  listener = await createUser('listener');
});
afterAll(async () => stop?.());

type PgError = { code?: string | undefined; message: string };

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

const announcement = (over: Partial<typeof newsPosts.$inferInsert> = {}) => ({
  kind: 'announcement' as const,
  title: 'Урок в пятницу переносится',
  body: 'Встречаемся в субботу в то же время.',
  createdBy: assistant,
  ...over,
});

const live = (over: Partial<typeof newsPosts.$inferInsert> = {}) => ({
  kind: 'live' as const,
  title: 'Эфир: вопросы и ответы',
  startsAt: new Date(Date.now() + 86_400_000),
  platform: 'telegram' as const,
  link: 'https://t.me/example_channel',
  createdBy: editor,
  ...over,
});

async function draft(values: typeof newsPosts.$inferInsert = announcement()) {
  const [row] = await db.insert(newsPosts).values(values).returning({ id: newsPosts.id });
  return row!.id;
}

const publish = (id: string, by: string) =>
  db.update(newsPosts).set({ status: 'published', publishedBy: by }).where(eq(newsPosts.id, id));

const notify = (id: string, by: string, at: Date = new Date('2020-01-01T00:00:00Z')) =>
  db.update(newsPosts).set({ notifiedBy: by, notifiedAt: at }).where(eq(newsPosts.id, id));

async function row(id: string) {
  const [r] = await db.select().from(newsPosts).where(eq(newsPosts.id, id));
  return r!;
}

describe('записи «Новостей»', () => {
  it('создаются только черновиком; дату публикации и уведомление ставит база', async () => {
    const e = await pgError(
      db.insert(newsPosts).values({ ...announcement(), status: 'published' }),
    );
    expect(e.message).toMatch(/created as a draft/);
    const id = await draft({
      ...announcement(),
      publishedAt: new Date('2020-01-01'),
      publishedBy: teacher,
      notifiedAt: new Date('2020-01-01'),
      notifiedBy: teacher,
    });
    const r = await row(id);
    expect([r.publishedAt, r.publishedBy, r.notifiedAt, r.notifiedBy]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('публикуют преподаватель, редактор и помощник, но не модератор и не слушатель', async () => {
    for (const by of [moderator, listener]) {
      const id = await draft();
      expect((await pgError(publish(id, by))).message).toMatch(
        /teacher, an editor or an assistant/,
      );
    }
    for (const by of [teacher, editor, assistant]) {
      const id = await draft();
      const before = Date.now();
      await publish(id, by);
      const r = await row(id);
      expect(r.status).toBe('published');
      expect(r.publishedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    }
  });

  it('заблокированный член команды не публикует', async () => {
    const blocked = await createUser('editor');
    await db.update(users).set({ status: 'blocked' }).where(eq(users.id, blocked));
    const id = await draft();
    expect((await pgError(publish(id, blocked))).message).toMatch(/teacher, an editor/);
  });

  it('дата публикации не подделывается; снятая с публикации запись забывает публикующего', async () => {
    const id = await draft();
    await publish(id, editor);
    const published = (await row(id)).publishedAt;
    await db
      .update(newsPosts)
      .set({ publishedAt: new Date('2020-01-01'), title: 'Новое название' })
      .where(eq(newsPosts.id, id));
    expect((await row(id)).publishedAt).toEqual(published);
    // кто опубликовал, не переписывается: повторное «Опубликовать» — не новая публикация
    expect(
      (
        await pgError(
          db.update(newsPosts).set({ publishedBy: teacher }).where(eq(newsPosts.id, id)),
        )
      ).message,
    ).toMatch(/who published a post does not change/);
    expect((await row(id)).publishedBy).toBe(editor);
    await db.update(newsPosts).set({ status: 'draft' }).where(eq(newsPosts.id, id));
    const r = await row(id);
    expect([r.status, r.publishedBy]).toEqual(['draft', null]);
  });

  it('вид записи не меняется', async () => {
    const id = await draft();
    const e = await pgError(
      db
        .update(newsPosts)
        .set({ kind: 'live', startsAt: new Date(), platform: 'zoom' })
        .where(eq(newsPosts.id, id)),
    );
    expect(e.message).toMatch(/kind of a post does not change/);
  });

  it('у анонса эфира есть время и площадка, у объявления — нет', async () => {
    for (const bad of [
      live({ startsAt: null }),
      live({ platform: null }),
      announcement({ startsAt: new Date() }),
      announcement({ platform: 'zoom' }),
    ]) {
      expect((await pgError(draft(bad))).message).toMatch(/news_posts_live/);
    }
    // ссылка у эфира может появиться позже
    expect(await draft(live({ link: null }))).toBeTruthy();
  });

  it('ссылка — только https и без пробелов', async () => {
    for (const link of ['http://t.me/x', 'javascript:alert(1)', 'https://t.me/a b', 'ftp://x']) {
      expect((await pgError(draft(announcement({ link })))).message).toMatch(/news_posts_link/);
    }
    expect(await draft(announcement({ link: 'https://t.me/example' }))).toBeTruthy();
  });

  it('пустое название и слишком длинный текст база не примет', async () => {
    expect((await pgError(draft(announcement({ title: '  ' })))).message).toMatch(
      /news_posts_title/,
    );
    expect((await pgError(draft(announcement({ body: 'я'.repeat(5001) })))).message).toMatch(
      /news_posts_body/,
    );
  });
});

describe('сообщить подписчикам', () => {
  it('только преподаватель и только об опубликованной записи; время — базы', async () => {
    const id = await draft(live());
    expect((await pgError(notify(id, teacher))).message).toMatch(/only a teacher notifies/);
    await publish(id, editor);
    for (const by of [editor, assistant, listener]) {
      expect((await pgError(notify(id, by))).message).toMatch(/only a teacher notifies/);
    }
    const before = Date.now();
    await notify(id, teacher);
    const r = await row(id);
    expect(r.notifiedBy).toBe(teacher);
    expect(r.notifiedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // снять отметку нельзя
    expect(
      (await pgError(db.update(newsPosts).set({ notifiedAt: null }).where(eq(newsPosts.id, id))))
        .message,
    ).toMatch(/only a teacher notifies/);
  });

  it('время правки ставит база; уведомление и уход автора правкой не считаются', async () => {
    const leaving = await createUser('teacher');
    const id = await draft();
    const stamp = new Date('2020-01-01T00:00:00Z');
    // своё время из приложения база не берёт: часы одни с notified_at
    await db
      .update(newsPosts)
      .set({ title: 'Правка', updatedAt: stamp })
      .where(eq(newsPosts.id, id));
    const edited = (await row(id)).updatedAt;
    expect(edited.getTime()).toBeGreaterThan(stamp.getTime());
    await publish(id, leaving);
    const published = (await row(id)).updatedAt;
    expect(published.getTime()).toBeGreaterThanOrEqual(edited.getTime());
    // отметка об уведомлении — не правка: «изменили после уведомления» не загорается
    await db
      .update(newsPosts)
      .set({ notifiedBy: leaving, notifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(newsPosts.id, id));
    let r = await row(id);
    expect(r.updatedAt).toEqual(published);
    expect(r.updatedAt.getTime()).toBeLessThanOrEqual(r.notifiedAt!.getTime());
    await db.delete(users).where(eq(users.id, leaving));
    r = await row(id);
    expect(r.updatedAt).toEqual(published);
    // правка содержания после уведомления — новое время
    await db.update(newsPosts).set({ body: 'Новый текст' }).where(eq(newsPosts.id, id));
    r = await row(id);
    expect(r.updatedAt.getTime()).toBeGreaterThan(r.notifiedAt!.getTime());
  });

  it('удаление пользователя, который сообщал, запись не ломает', async () => {
    const leaving = await createUser('teacher');
    const id = await draft();
    await publish(id, leaving);
    await notify(id, leaving);
    await db.delete(users).where(eq(users.id, leaving));
    const r = await row(id);
    expect([r.publishedBy, r.notifiedBy]).toEqual([null, null]);
    expect(r.notifiedAt).not.toBeNull();
  });
});

describe('текст уведомления', () => {
  it('база запоминает его в момент «Сообщить»: правка после этого рассылку не меняет', async () => {
    const id = await draft(live());
    expect((await row(id)).notice).toBeNull();
    await publish(id, editor);
    await notify(id, teacher);
    const r = await row(id);
    const first = r.notice!;
    expect(first).toMatchObject({
      title: 'Эфир: вопросы и ответы',
      body: '',
      link: 'https://t.me/example_channel',
      platform: 'telegram',
      update: false,
    });
    expect(new Date(String(first.starts_at)).getTime()).toBe(r.startsAt!.getTime());
    // помощник правит запись после уведомления: подписчики получат то, что одобрил преподаватель
    await db
      .update(newsPosts)
      .set({
        title: 'Другой заголовок',
        link: 'https://example.org/other',
        notice: { ...first, title: 'Подмена', link: 'https://example.org/fake' },
      })
      .where(eq(newsPosts.id, id));
    expect((await row(id)).notice).toEqual(first);
    // преподаватель сообщает ещё раз: новый текст и пометка, что это изменения
    await notify(id, teacher);
    expect((await row(id)).notice).toMatchObject({
      title: 'Другой заголовок',
      link: 'https://example.org/other',
      update: true,
    });
  });

  it('у объявления нет времени и площадки; повтор после снятия с публикации — не «изменения»', async () => {
    const id = await draft();
    await publish(id, teacher);
    await notify(id, teacher);
    expect((await row(id)).notice).toEqual({
      title: 'Урок в пятницу переносится',
      body: 'Встречаемся в субботу в то же время.',
      link: null,
      starts_at: null,
      platform: null,
      update: false,
    });
    await db.update(newsPosts).set({ status: 'draft' }).where(eq(newsPosts.id, id));
    await publish(id, teacher);
    await notify(id, teacher);
    expect((await row(id)).notice).toMatchObject({ update: false });
  });
});

describe('первый выход урока', () => {
  const at = new Date('2026-01-01T00:00:00Z');
  const lessonValues = (slug: string, type: 'lesson' | 'short' = 'lesson') => ({
    type,
    format: 'video' as const,
    slug,
    title: { ru: 'Урок' },
  });
  const published = { status: 'published' as const, publishedAt: at, verifiedAt: at };
  const events = async (id: string) =>
    (await db.select().from(lessonEvents).where(eq(lessonEvents.contentItemId, id))).length;

  it('публикация урока записывается один раз, повторная — нет', async () => {
    const [item] = await db
      .insert(contentItems)
      .values(lessonValues('event-draft'))
      .returning({ id: contentItems.id });
    const id = item!.id;
    expect(await events(id)).toBe(0);
    await db
      .update(contentItems)
      .set({ ...published, verifiedBy: teacher })
      .where(eq(contentItems.id, id));
    expect(await events(id)).toBe(1);
    await db.update(contentItems).set({ status: 'archived' }).where(eq(contentItems.id, id));
    await db.update(contentItems).set({ status: 'published' }).where(eq(contentItems.id, id));
    expect(await events(id)).toBe(1);
  });

  it('урок, сразу добавленный опубликованным, тоже записан; Shorts — нет', async () => {
    const [item, short] = await db
      .insert(contentItems)
      .values([
        { ...lessonValues('event-direct'), ...published, verifiedBy: teacher },
        { ...lessonValues('event-short', 'short'), ...published, verifiedBy: teacher },
      ])
      .returning({ id: contentItems.id });
    expect(await events(item!.id)).toBe(1);
    expect(await events(short!.id)).toBe(0);
  });
});

describe('подписки и очередь', () => {
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };

  it('подписка браузера: адрес https, ключи нужной длины', async () => {
    for (const bad of [
      { endpoint: 'http://fcm.googleapis.com/x', ...keys },
      { endpoint: 'https://fcm.googleapis.com/x', p256dh: 'B'.repeat(86), auth: keys.auth },
      { endpoint: 'https://fcm.googleapis.com/x', p256dh: keys.p256dh, auth: 'a+b/'.repeat(5) },
    ]) {
      expect(
        (await pgError(db.insert(pushSubscriptions).values({ userId: listener, ...bad }))).message,
      ).toMatch(/push_subscriptions_/);
    }
    await db
      .insert(pushSubscriptions)
      .values({ userId: listener, endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys });
    // один адрес — одно устройство
    const e = await pgError(
      db
        .insert(pushSubscriptions)
        .values({ userId: teacher, endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys }),
    );
    expect(e.code).toBe('23505');
  });

  /** Задания о записи ставятся только в транзакции, где преподаватель сообщил о ней. */
  const inNotice = (id: string, work: (tx: Pick<Database, 'insert'>) => Promise<unknown>) =>
    db.transaction(async (tx) => {
      await tx
        .update(newsPosts)
        .set({ notifiedBy: teacher, notifiedAt: new Date() })
        .where(eq(newsPosts.id, id));
      await work(tx);
    });

  it('задание — либо о записи, либо сводка за день', async () => {
    const id = await draft();
    await publish(id, teacher);
    for (const bad of [
      { kind: 'news' as const },
      { kind: 'news' as const, newsId: id, roundOn: '2026-12-24' },
      { kind: 'digest' as const, newsId: id },
      { kind: 'digest' as const },
    ]) {
      expect(
        (
          await pgError(
            inNotice(id, (tx) => tx.insert(notificationJobs).values({ userId: listener, ...bad })),
          )
        ).message,
      ).toMatch(/notification_jobs_kind/);
    }
    await inNotice(id, (tx) =>
      tx.insert(notificationJobs).values({ userId: listener, kind: 'news', newsId: id }),
    );
    await db
      .insert(notificationJobs)
      .values({ userId: listener, kind: 'digest', roundOn: '2026-12-24' });
    const [{ n }] = (
      await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM notification_jobs WHERE user_id = ${listener}`,
      )
    ).rows as [{ n: number }];
    expect(n).toBe(2);
  });

  it('о записи задание ставит только «Сообщить» преподавателя, в той же транзакции', async () => {
    const id = await draft();
    const job = () =>
      db.insert(notificationJobs).values({ userId: moderator, kind: 'news', newsId: id });
    const refused = /a news job is queued only when a teacher notifies/;
    // черновик
    expect((await pgError(inNotice(id, () => job()))).message).toMatch(/only a teacher notifies/);
    await publish(id, assistant);
    // опубликованная, но без отметки преподавателя
    expect((await pgError(job())).message).toMatch(refused);
    // отметка из прошлой транзакции не годится: так задание не поставить в обход
    await notify(id, teacher);
    expect((await pgError(job())).message).toMatch(refused);
    // задание нельзя и перевесить на другую запись
    const other = await draft();
    await publish(other, teacher);
    await inNotice(other, (tx) =>
      tx.insert(notificationJobs).values({ userId: moderator, kind: 'news', newsId: other }),
    );
    expect(
      (
        await pgError(
          db.update(notificationJobs).set({ newsId: id }).where(eq(notificationJobs.newsId, other)),
        )
      ).message,
    ).toMatch(refused);
    // повтор «Сообщить» обновляет уже стоящее задание
    await inNotice(other, (tx) =>
      tx
        .insert(notificationJobs)
        .values({ userId: moderator, kind: 'news', newsId: other })
        .onConflictDoUpdate({
          target: [notificationJobs.userId, notificationJobs.newsId],
          set: { attempts: 0 },
        }),
    );
    const jobs = await db
      .select({ pushedTo: notificationJobs.pushedTo })
      .from(notificationJobs)
      .where(eq(notificationJobs.newsId, other));
    expect(jobs).toEqual([{ pushedTo: [] }]);
  });
});
