import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, tstz, updatedAt } from './common';
import { collections, contentItems } from './content';
import { notificationKindEnum } from './enums';
import { newsPosts } from './news';
import { quizzes } from './quizzes';
import { users } from './users';

/**
 * Уведомления слушателям (ADR 0020): push в браузере и письма. Каждый канал
 * человек включает сам; что сообщать — тоже он. Рассылает только обработчик
 * уведомлений (pnpm notify:worker).
 */

/** «Следить за плейлистом»: новые уроки приходят в ежедневной сводке. */
export const collectionFollows = pgTable(
  'collection_follows',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.collectionId] }),
    index('collection_follows_collection_idx').on(t.collectionId),
  ],
);

/**
 * Настройки уведомлений. Строки нет — умолчания: писем нет (почту человек
 * включает сам), темы включены. Push — по подпискам браузеров ниже.
 */
export const notificationSettings = pgTable('notification_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** Письма на подтверждённую почту. */
  email: boolean('email').notNull().default(false),
  /** Эфиры и объявления, о которых сообщил преподаватель. */
  news: boolean('news').notNull().default(true),
  /** Новые уроки в плейлистах, за которыми человек следит. */
  lessons: boolean('lessons').notNull().default(true),
  /** Напоминания о повторении тестов. */
  reviews: boolean('reviews').notNull().default(true),
  updatedAt: updatedAt(),
});

/**
 * Подписка браузера на push (Push API). Адрес выдаёт служба push браузера;
 * сайт принимает только адреса известных служб (защита от SSRF, ADR 0020).
 * Один адрес — одно устройство: войдя под другим аккаунтом, браузер переходит к нему.
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    /** Открытый ключ браузера (P-256, 65 байт) и секрет (16 байт), base64url. */
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: createdAt(),
    /** Последняя доставка; null — ещё не было. */
    lastSuccessAt: tstz('last_success_at'),
    /**
     * Служба push отказывает в доступе (401, 403) с этого времени и с тех пор ни
     * одной доставки. Так бывает и по вине сайта (часы, ключи), поэтому подписка
     * удаляется не сразу, а если отказы идут неделю.
     */
    failingSince: tstz('failing_since'),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_uq').on(t.endpoint),
    index('push_subscriptions_user_idx').on(t.userId),
    check(
      'push_subscriptions_endpoint',
      sql`${t.endpoint} ~ '^https://[^[:space:]]+$' AND char_length(${t.endpoint}) <= 2000`,
    ),
    check(
      'push_subscriptions_keys',
      sql`${t.p256dh} ~ '^[A-Za-z0-9_-]{87}$' AND ${t.auth} ~ '^[A-Za-z0-9_-]{22}$'`,
    ),
  ],
);

/**
 * Очередь уведомлений: одна строка — одному человеку об одной записи «Новостей»
 * или его сводка за день. Каналы отмечаются по отдельности: сбой почты не
 * повторяет уже доставленный push. Сделанное задание удаляется.
 */
export const notificationJobs = pgTable(
  'notification_jobs',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: notificationKindEnum('kind').notNull(),
    newsId: uuid('news_id').references(() => newsPosts.id, { onDelete: 'cascade' }),
    /** Сводка: день по поясу сайта. */
    roundOn: date('round_on', { mode: 'string' }),
    /** Сводка: новые уроки и тесты, которые пора повторить. */
    lessonIds: uuid('lesson_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    quizIds: uuid('quiz_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    emailDone: boolean('email_done').notNull().default(false),
    pushDone: boolean('push_done').notNull().default(false),
    /** Браузеры (push_subscriptions.id), куда push уже дошёл: повтор их не трогает. */
    pushedTo: uuid('pushed_to')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: tstz('next_attempt_at').notNull().defaultNow(),
    /** Задание занято обработчиком до этого времени. */
    leaseUntil: tstz('lease_until'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('notification_jobs_news_uq').on(t.userId, t.newsId),
    uniqueIndex('notification_jobs_round_uq').on(t.userId, t.roundOn),
    index('notification_jobs_due_idx').on(t.nextAttemptAt),
    check(
      'notification_jobs_kind',
      sql`(${t.kind} = 'news') = (${t.newsId} IS NOT NULL) AND (${t.kind} = 'digest') = (${t.roundOn} IS NOT NULL)`,
    ),
    check('notification_jobs_attempts', sql`${t.attempts} >= 0`),
  ],
);

/**
 * Урок впервые вышел на сайт: запись ставит база (триггер на content_items), и
 * ежедневная сводка сообщает о нём тем, кто следит за его плейлистом. Повторная
 * публикация уведомления не повторяет.
 */
export const lessonEvents = pgTable(
  'lesson_events',
  {
    contentItemId: uuid('content_item_id')
      .primaryKey()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    publishedAt: tstz('published_at').notNull().defaultNow(),
    /** Вошёл в сводку (или устарел для неё). */
    processedAt: tstz('processed_at'),
  },
  (t) => [
    index('lesson_events_pending_idx')
      .on(t.publishedAt)
      .where(sql`${t.processedAt} IS NULL`),
  ],
);

/** О повторении теста к этому сроку уже напомнили: второй раз не напоминаем. */
export const reviewReminders = pgTable(
  'review_reminders',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    quizId: uuid('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.quizId, t.dueOn] })],
);
