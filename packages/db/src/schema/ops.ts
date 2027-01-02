import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { tstz } from './common';
import { contentItems } from './content';

/**
 * Фоновые службы (обработка аудио, импорт, резервная копия): когда последний
 * раз отметились и чем кончилось. По этой таблице кабинет предупреждает о сбое,
 * а /api/health/ready отвечает мониторингу.
 */
export const serviceStatus = pgTable('service_status', {
  name: varchar('name', { length: 40 }).primaryKey(),
  ok: boolean('ok').notNull().default(true),
  seenAt: tstz('seen_at').notNull(),
  /** Последний успешный проход. */
  lastOkAt: tstz('last_ok_at'),
  /** Код ошибки без личных данных. */
  error: varchar('error', { length: 100 }),
});

/**
 * Сколько раз урок начали и дослушали за день. Только числа: кто слушал, не
 * хранится и восстановить нельзя.
 */
export const contentStats = pgTable(
  'content_stats',
  {
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    starts: integer('starts').notNull().default(0),
    finishes: integer('finishes').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.contentItemId, t.day] }),
    index('content_stats_day_idx').on(t.day),
    check('content_stats_nonneg', sql`${t.starts} >= 0 AND ${t.finishes} >= 0`),
  ],
);

/** Кому и о каком сбое уже написали: одно письмо на сбой, а не каждую минуту. */
export const alerts = pgTable('alerts', {
  key: text('key').primaryKey(),
  openedAt: tstz('opened_at').notNull(),
  mailedAt: tstz('mailed_at'),
});

/**
 * Обновление сайта (ADR 0036), одна строка. Сайт пишет только auto и requestedAt:
 * «обновляться самому» и «обновить сейчас». Остальное пишет сервер
 * (deploy/site.sh tick); пока он не отмечался, обновлять сайт отсюда нечем.
 */
export const siteUpdate = pgTable(
  'site_update',
  {
    id: integer('id').primaryKey().default(1),
    auto: boolean('auto').notNull().default(true),
    requestedAt: tstz('requested_at'),
    seenAt: tstz('seen_at'),
    checkedAt: tstz('checked_at'),
    currentVersion: varchar('current_version', { length: 60 }),
    latestVersion: varchar('latest_version', { length: 60 }),
    state: varchar('state', { length: 10 }).notNull().default('idle'),
    step: varchar('step', { length: 40 }),
    error: varchar('error', { length: 40 }),
    finishedAt: tstz('finished_at'),
  },
  (t) => [
    check('site_update_single', sql`${t.id} = 1`),
    check('site_update_state', sql`${t.state} IN ('idle', 'running', 'ok', 'fail')`),
  ],
);
