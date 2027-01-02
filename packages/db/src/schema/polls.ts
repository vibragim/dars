import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, trimmedLength, tstz, updatedAt } from './common';
import { collections, contentItems } from './content';
import { postStatusEnum } from './enums';
import { users } from './users';

/**
 * Опросы мнений (ADR 0019). Видят все, голосуют вошедшие. Кто как голосовал, в
 * базе не записано: вместо id пользователя — метка, своя в каждом опросе.
 * Правила целостности продублированы триггерами (миграция 0013).
 */
export const polls = pgTable(
  'polls',
  {
    id: id(),
    question: text('question').notNull(),
    /** Можно отметить несколько вариантов. */
    multiple: boolean('multiple').notNull().default(false),
    status: postStatusEnum('status').notNull().default('draft'),
    /** Опрос к уроку или к плейлисту. В «Новостях» опрос виден в любом случае. */
    contentItemId: uuid('content_item_id').references(() => contentItems.id, {
      onDelete: 'set null',
    }),
    collectionId: uuid('collection_id').references(() => collections.id, { onDelete: 'set null' }),
    /** До этого времени можно голосовать; null — пока команда не завершит опрос. */
    closesAt: tstz('closes_at'),
    /** Сколько человек проголосовало. Считает база (триггер poll_votes_guard). */
    voters: integer('voters').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    /** Когда опрос в последний раз вышел на сайт. Ставит база. */
    publishedAt: tstz('published_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('polls_feed_idx').on(t.status, t.publishedAt),
    index('polls_lesson_idx').on(t.contentItemId),
    index('polls_collection_idx').on(t.collectionId),
    check('polls_question', trimmedLength(t.question, 1, 300)),
    check('polls_one_place', sql`${t.contentItemId} IS NULL OR ${t.collectionId} IS NULL`),
    check('polls_voters', sql`${t.voters} >= 0`),
    check('polls_published', sql`${t.status} = 'draft' OR ${t.publishedAt} IS NOT NULL`),
  ],
);

/** Варианты ответа: от 2 до 10 (номер места 0–9), без повторов. */
export const pollOptions = pgTable(
  'poll_options',
  {
    id: id(),
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    text: text('text').notNull(),
  },
  (t) => [
    uniqueIndex('poll_options_position_uq').on(t.pollId, t.position),
    uniqueIndex('poll_options_text_uq').on(t.pollId, sql`lower(${t.text})`),
    check('poll_options_position', sql`${t.position} BETWEEN 0 AND 9`),
    check('poll_options_text', trimmedLength(t.text, 1, 200)),
  ],
);

/**
 * Голос: одна строка на человека в опросе. voter — HMAC (ключ выведен из
 * AUTH_SECRET) от id опроса и id пользователя: по базе не узнать, кто голосовал,
 * и не связать голоса одного человека в разных опросах. Времени голоса нет:
 * по нему голос сопоставили бы с журналом входов.
 */
export const pollVotes = pgTable(
  'poll_votes',
  {
    pollId: uuid('poll_id')
      .notNull()
      .references(() => polls.id, { onDelete: 'cascade' }),
    voter: text('voter').notNull(),
    optionIds: uuid('option_ids').array().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.pollId, t.voter] }),
    check('poll_votes_voter', sql`${t.voter} ~ '^[A-Za-z0-9_-]{43}$'`),
    check('poll_votes_choice', sql`cardinality(${t.optionIds}) BETWEEN 1 AND 10`),
  ],
);
