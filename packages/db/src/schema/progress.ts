import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, id, tstz } from './common';
import { contentItems } from './content';
import { users } from './users';

/** Позиция прослушивания для синхронизации между устройствами. */
export const playbackPositions = pgTable(
  'playback_positions',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    positionSec: integer('position_sec').notNull(),
    durationSec: integer('duration_sec'),
    completedAt: tstz('completed_at'),
    /** Время события на клиенте: при конфликте побеждает более позднее. */
    clientUpdatedAt: tstz('client_updated_at').notNull(),
    clientEventId: text('client_event_id'),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.contentItemId] }),
    index('playback_positions_user_recent_idx').on(t.userId, t.updatedAt),
    check('playback_positions_nonneg', sql`${t.positionSec} >= 0`),
  ],
);

/** «Сохранить момент». */
export const bookmarks = pgTable(
  'bookmarks',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    positionSec: integer('position_sec').notNull(),
    note: varchar('note', { length: 280 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('bookmarks_user_idx').on(t.userId, t.createdAt),
    check('bookmarks_position_nonneg', sql`${t.positionSec} >= 0`),
  ],
);
