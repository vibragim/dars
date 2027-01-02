import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, hasText, id, localized, trimmedLength, tstz, updatedAt } from './common';
import { answerVisibilityEnum, questionStatusEnum } from './enums';
import { users } from './users';

/**
 * Вопросы преподавателю (ADR 0018). Автор всегда скрыт: id пользователя в этих
 * таблицах нет. Вместо него — запечатанный конверт в question_author_links
 * (открыть может только обработчик уведомлений) и метка author_lookup для
 * «Мои вопросы». Правила целостности продублированы триггерами (миграция 0012).
 */

/** Справочник тем ответов; ведёт преподаватель. */
export const questionTopics = pgTable(
  'question_topics',
  {
    id: id(),
    title: localized('title').notNull(),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [check('question_topics_title_text', hasText(t.title))],
);

export const answers = pgTable(
  'answers',
  {
    id: id(),
    /** № ответа и адрес /q/<номер>. Выдаёт база при первой публикации, потом не меняется. */
    number: integer('number'),
    visibility: answerVisibilityEnum('visibility').notNull(),
    /** Вопрос, как его видят читатели: преподаватель убирает имена и подробности. */
    questionText: text('question_text').notNull(),
    body: text('body').notNull(),
    topicId: uuid('topic_id').references(() => questionTopics.id, { onDelete: 'set null' }),
    /** Пишет и меняет ответ только преподаватель: каждое изменение подтверждается заново. */
    verifiedBy: uuid('verified_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    verifiedAt: tstz('verified_at').notNull(),
    /** Первая публикация. Снятый с публикации ответ сохраняет и дату, и номер. */
    publishedAt: tstz('published_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Для поиска по ответам: вопрос и ответ, нормализованные (см. миграцию 0004). */
    searchText: text('search_text').generatedAlwaysAs(
      sql`search_normalize(question_text || ' ' || body)`,
    ),
    /** Для «Возможно, ответ уже есть»: только текст вопроса. */
    questionSearch: text('question_search').generatedAlwaysAs(sql`search_normalize(question_text)`),
  },
  (t) => [
    uniqueIndex('answers_number_uq').on(t.number),
    index('answers_feed_idx').on(t.visibility, t.publishedAt),
    index('answers_topic_idx').on(t.topicId),
    index('answers_search_idx').using('gin', sql`${t.searchText} gin_trgm_ops`),
    index('answers_question_search_idx').using('gin', sql`${t.questionSearch} gin_trgm_ops`),
    check(
      'answers_public_numbered',
      sql`${t.visibility} <> 'public' OR (${t.number} IS NOT NULL AND ${t.publishedAt} IS NOT NULL)`,
    ),
    check('answers_number_positive', sql`${t.number} IS NULL OR ${t.number} > 0`),
    check('answers_question_text', trimmedLength(t.questionText, 1, 2000)),
    check('answers_body', trimmedLength(t.body, 1, 20_000)),
  ],
);

export const questions = pgTable(
  'questions',
  {
    /** Случайный UUID v4, а не v7: v7 хранит точное время вопроса. */
    id: uuid('id').primaryKey().defaultRandom(),
    /** Текст автора. Не меняется: для читателей преподаватель правит answers.question_text. */
    body: text('body').notNull(),
    status: questionStatusEnum('status').notNull().default('new'),
    answerId: uuid('answer_id').references(() => answers.id, { onDelete: 'restrict' }),
    /** HMAC id автора (ключ выведен из AUTH_SECRET) для «Мои вопросы»; сам id не хранится. */
    authorLookup: text('author_lookup').notNull(),
    /** С точностью до часа: точное время помогло бы сопоставить вопрос со входом на сайт. */
    createdAt: tstz('created_at')
      .notNull()
      .default(sql`date_trunc('hour', now(), 'UTC')`),
  },
  (t) => [
    index('questions_inbox_idx').on(t.status, t.createdAt),
    index('questions_author_idx').on(t.authorLookup),
    index('questions_answer_idx').on(t.answerId),
    check('questions_body', trimmedLength(t.body, 15, 2000)),
    check('questions_answered', sql`(${t.status} = 'answered') = (${t.answerId} IS NOT NULL)`),
    check('questions_author_lookup', sql`${t.authorLookup} ~ '^[A-Za-z0-9_-]{43}$'`),
    check(
      'questions_created_hour',
      sql`${t.createdAt} = date_trunc('hour', ${t.createdAt}, 'UTC')`,
    ),
  ],
);

/**
 * Связь «вопрос → автор»: конверт X25519 + AES-256-GCM (apps/web/server/question-crypto.ts).
 * Сайт только запечатывает; открыть может обработчик уведомлений своим закрытым
 * ключом. Не меняется; удаляется после письма автору.
 */
export const questionAuthorLinks = pgTable(
  'question_author_links',
  {
    questionId: uuid('question_id')
      .primaryKey()
      .references(() => questions.id, { onDelete: 'cascade' }),
    sealed: text('sealed').notNull(),
  },
  (t) => [
    check(
      'question_author_links_sealed',
      sql`${t.sealed} ~ '^q1\\.[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{1,200}$'`,
    ),
  ],
);

/**
 * Очередь писем «на ваш вопрос ответили». Адресата здесь нет: его узнаёт только
 * обработчик уведомлений из конверта. После письма строка и конверт удаляются.
 * Письма уходят пачкой раз в день (ADR 0018):
 * - queued_at — когда ответили; по нему считается, сколько письмо ждёт пачки;
 * - next_attempt_at — не раньше этого времени (ответ после часа отправки ждёт
 *   следующего дня, повтор после сбоя почты — своего срока);
 * - released_at — пачка решила отправить: дальше письмо уходит без ожидания
 *   пачки, в том числе после сбоя обработчика;
 * - lease_until — задание занято обработчиком до этого времени.
 */
export const questionNotifications = pgTable(
  'question_notifications',
  {
    questionId: uuid('question_id')
      .primaryKey()
      .references(() => questions.id, { onDelete: 'cascade' }),
    attempts: smallint('attempts').notNull().default(0),
    queuedAt: tstz('queued_at').notNull().defaultNow(),
    nextAttemptAt: tstz('next_attempt_at').notNull().defaultNow(),
    releasedAt: tstz('released_at'),
    leaseUntil: tstz('lease_until'),
  },
  (t) => [
    index('question_notifications_due_idx').on(t.nextAttemptAt),
    check('question_notifications_attempts', sql`${t.attempts} >= 0`),
    // до решения пачки у письма нет ни повторов, ни захвата обработчиком
    check(
      'question_notifications_released',
      sql`${t.releasedAt} IS NOT NULL OR (${t.attempts} = 0 AND ${t.leaseUntil} IS NULL)`,
    ),
  ],
);
