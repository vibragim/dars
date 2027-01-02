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
 * Тесты знаний с автопроверкой (ADR 0019). Публикует только преподаватель.
 * У опубликованного теста можно поправить тексты, но не вопросы, варианты и
 * верные ответы. Правила продублированы триггерами (миграция 0013).
 */
export const quizzes = pgTable(
  'quizzes',
  {
    id: id(),
    title: text('title').notNull(),
    /** О чём тест — пара строк перед вопросами. */
    intro: text('intro'),
    status: postStatusEnum('status').notNull().default('draft'),
    contentItemId: uuid('content_item_id').references(() => contentItems.id, {
      onDelete: 'set null',
    }),
    collectionId: uuid('collection_id').references(() => collections.id, { onDelete: 'set null' }),
    /** Сколько раз тест проходили. Считает база (триггер quiz_attempts_guard). */
    attempts: integer('attempts').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    /** Когда тест в последний раз вышел на сайт. Ставит база. */
    publishedAt: tstz('published_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('quizzes_feed_idx').on(t.status, t.publishedAt),
    index('quizzes_lesson_idx').on(t.contentItemId),
    index('quizzes_collection_idx').on(t.collectionId),
    check('quizzes_title', trimmedLength(t.title, 1, 200)),
    check('quizzes_intro', sql`${t.intro} IS NULL OR (${trimmedLength(t.intro, 1, 2000)})`),
    check('quizzes_one_place', sql`${t.contentItemId} IS NULL OR ${t.collectionId} IS NULL`),
    check('quizzes_attempts', sql`${t.attempts} >= 0`),
    check('quizzes_published', sql`${t.status} = 'draft' OR ${t.publishedAt} IS NOT NULL`),
  ],
);

/** Вопросы теста: до 50 (номер места 0–49). */
export const quizQuestions = pgTable(
  'quiz_questions',
  {
    id: id(),
    quizId: uuid('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    text: text('text').notNull(),
    /** Пояснение — видно после проверки. */
    explanation: text('explanation'),
  },
  (t) => [
    uniqueIndex('quiz_questions_position_uq').on(t.quizId, t.position),
    check('quiz_questions_position', sql`${t.position} BETWEEN 0 AND 49`),
    check('quiz_questions_text', trimmedLength(t.text, 1, 1000)),
    check(
      'quiz_questions_explanation',
      sql`${t.explanation} IS NULL OR (${trimmedLength(t.explanation, 1, 2000)})`,
    ),
  ],
);

/** Варианты ответа на вопрос теста: от 2 до 6, хотя бы один верный. */
export const quizOptions = pgTable(
  'quiz_options',
  {
    id: id(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => quizQuestions.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    text: text('text').notNull(),
    correct: boolean('correct').notNull().default(false),
  },
  (t) => [
    uniqueIndex('quiz_options_position_uq').on(t.questionId, t.position),
    uniqueIndex('quiz_options_text_uq').on(t.questionId, sql`lower(${t.text})`),
    check('quiz_options_position', sql`${t.position} BETWEEN 0 AND 5`),
    check('quiz_options_text', trimmedLength(t.text, 1, 300)),
  ],
);

/**
 * Попытка пройти тест. Результаты видит только сам человек; команда — лишь
 * общие цифры. По времени попыток считаются повторения через 1, 7 и 30 дней.
 */
export const quizAttempts = pgTable(
  'quiz_attempts',
  {
    id: id(),
    quizId: uuid('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Верных ответов. База сверяет с ответами при завершении транзакции. */
    score: smallint('score').notNull(),
    /** Вопросов в тесте. */
    total: smallint('total').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('quiz_attempts_user_idx').on(t.userId, t.quizId, t.createdAt),
    index('quiz_attempts_quiz_idx').on(t.quizId),
    check('quiz_attempts_total', sql`${t.total} BETWEEN 1 AND 50`),
    check('quiz_attempts_score', sql`${t.score} BETWEEN 0 AND ${t.total}`),
  ],
);

/** Ответ в попытке: что выбрано и верно ли (верно ли — решает база). */
export const quizAttemptAnswers = pgTable(
  'quiz_attempt_answers',
  {
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => quizAttempts.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => quizQuestions.id, { onDelete: 'cascade' }),
    optionIds: uuid('option_ids').array().notNull(),
    correct: boolean('correct').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.attemptId, t.questionId] }),
    index('quiz_attempt_answers_question_idx').on(t.questionId),
    check('quiz_attempt_answers_choice', sql`cardinality(${t.optionIds}) BETWEEN 1 AND 6`),
  ],
);
