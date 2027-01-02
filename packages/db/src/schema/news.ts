import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, trimmedLength, tstz, updatedAt } from './common';
import { livePlatformEnum, newsKindEnum, postStatusEnum } from './enums';
import { users } from './users';

/**
 * Что ушло подписчикам при последнем «Сообщить»: текст записи в ту минуту.
 * Ставит база (триггер news_posts_guard); update — уведомление не первое, и
 * текст с прошлого изменился.
 */
export type NewsNotice = {
  title: string;
  body: string;
  link: string | null;
  /** Время начала эфира (ISO 8601); у объявления — null. */
  starts_at: string | null;
  platform: (typeof livePlatformEnum.enumValues)[number] | null;
  update: boolean;
};

/**
 * Записи «Новостей» (ADR 0020): объявления (расписание, новости) и анонсы эфиров.
 * Опросы и тесты живут в своих таблицах и встают в ту же ленту. Публикуют
 * преподаватель, редактор и помощник (announcement.publish); сообщить подписчикам
 * может только преподаватель (notify.broadcast). Правила продублированы
 * триггером news_posts_guard (миграция 0014).
 */
export const newsPosts = pgTable(
  'news_posts',
  {
    id: id(),
    kind: newsKindEnum('kind').notNull(),
    title: text('title').notNull(),
    /** Простой текст: абзацы и ссылки, без разметки. */
    body: text('body').notNull().default(''),
    /** Анонс эфира: когда начнётся. */
    startsAt: tstz('starts_at'),
    /** Анонс эфира: где он идёт. */
    platform: livePlatformEnum('platform'),
    /** Ссылка на эфир или по теме объявления, только https. У эфира может появиться позже. */
    link: text('link'),
    status: postStatusEnum('status').notNull().default('draft'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    /** Когда запись в последний раз вышла на сайт. Ставит база. */
    publishedAt: tstz('published_at'),
    /**
     * Кто и когда в последний раз сообщил подписчикам. Время ставит база. Пару
     * не связываем CHECK: удалённый пользователь обнуляет notified_by.
     */
    notifiedBy: uuid('notified_by').references(() => users.id, { onDelete: 'set null' }),
    notifiedAt: tstz('notified_at'),
    /** Текст, который получат подписчики: правка после «Сообщить» рассылку не меняет. */
    notice: jsonb('notice').$type<NewsNotice>(),
    createdAt: createdAt(),
    /**
     * Правка содержания или статуса. Ставит база — те же часы, что у notified_at:
     * «изменили после уведомления» сравнивает два времени одних часов.
     */
    updatedAt: updatedAt(),
  },
  (t) => [
    index('news_posts_feed_idx').on(t.status, t.publishedAt),
    index('news_posts_live_idx')
      .on(t.status, t.startsAt)
      .where(sql`${t.kind} = 'live'`),
    check('news_posts_title', trimmedLength(t.title, 1, 200)),
    check('news_posts_body', sql`char_length(${t.body}) <= 5000`),
    check(
      'news_posts_live',
      sql`(${t.kind} = 'live') = (${t.startsAt} IS NOT NULL) AND (${t.kind} = 'live') = (${t.platform} IS NOT NULL)`,
    ),
    check(
      'news_posts_link',
      sql`${t.link} IS NULL OR (${t.link} ~ '^https://[^[:space:]]+$' AND char_length(${t.link}) <= 500)`,
    ),
    check('news_posts_published', sql`${t.status} = 'draft' OR ${t.publishedAt} IS NOT NULL`),
  ],
);
