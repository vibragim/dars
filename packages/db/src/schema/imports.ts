import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { collections, contentItems } from './content';
import { createdAt, id, tstz, updatedAt } from './common';
import { users } from './users';

export const importSourceEnum = pgEnum('import_source', ['youtube_playlist']);
/**
 * Место новой серии: по дате выхода на YouTube (новая — в конец, старая,
 * добавленная позже, — на своё место по дате) или по номеру в названии.
 */
export const importNumberingEnum = pgEnum('import_numbering', ['release', 'title']);
export const importPublishModeEnum = pgEnum('import_publish_mode', ['publish', 'draft']);
export const importLogLevelEnum = pgEnum('import_log_level', ['info', 'warning', 'error']);
/** Откуда запись журнала: синхронизация плейлиста, ссылки, Telegram, папка с файлами. */
export const importOriginEnum = pgEnum('import_origin', [
  'youtube_sync',
  'links',
  'telegram',
  'folder',
]);

/**
 * Правила автосинхронизации: «всё новое из этого плейлиста — в эту книгу».
 * Сразу публиковать может только правило преподавателя (проверяет триггер).
 */
export const importRules = pgTable(
  'import_rules',
  {
    id: id(),
    source: importSourceEnum('source').notNull(),
    /** id плейлиста YouTube. */
    externalId: text('external_id').notNull(),
    targetCollectionId: uuid('target_collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    numbering: importNumberingEnum('numbering').notNull().default('release'),
    /**
     * Образец номера: кусок названия с номером любой серии («Урок 1», «1-ра дакъа»).
     * Не регулярное выражение — число в образце означает «любой номер».
     */
    numberTemplate: varchar('number_template', { length: 60 }),
    publishMode: importPublishModeEnum('publish_mode').notNull().default('publish'),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    nextCheckAt: tstz('next_check_at').notNull().defaultNow(),
    lastCheckedAt: tstz('last_checked_at'),
    lastSuccessAt: tstz('last_success_at'),
    /** Сбои подряд: от них зависит, когда пробовать снова. */
    failures: smallint('failures').notNull().default(0),
    lastError: varchar('last_error', { length: 64 }),
    /**
     * Проход удался, но не полностью: ключ YouTube не сработал и прочитана
     * RSS-лента, без ключа не видно конца плейлиста, плейлист слишком большой.
     */
    lastWarning: varchar('last_warning', { length: 64 }),
    lockedUntil: tstz('locked_until'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('import_rules_source_external_uq').on(t.source, t.externalId),
    index('import_rules_due_idx')
      .on(t.nextCheckAt)
      .where(sql`${t.enabled}`),
    check('import_rules_external_id', sql`${t.externalId} ~ '^[A-Za-z0-9_-]{2,64}$'`),
    check('import_rules_failures', sql`${t.failures} BETWEEN 0 AND 10000`),
    // одно число (обычные или арабские цифры), рядом с ним — текст
    check(
      'import_rules_number_template',
      sql`${t.numberTemplate} IS NULL OR (char_length(${t.numberTemplate}) BETWEEN 2 AND 60 AND ${t.numberTemplate} ~ '^[^0-9٠-٩۰-۹]*[0-9٠-٩۰-۹]{1,4}[^0-9٠-٩۰-۹]*$')`,
    ),
  ],
);

/** Журнал импорта: что добавлено, что пропущено и почему. Без личных данных. */
export const importLog = pgTable(
  'import_log',
  {
    id: id(),
    ruleId: uuid('rule_id').references(() => importRules.id, { onDelete: 'set null' }),
    origin: importOriginEnum('origin').notNull().default('youtube_sync'),
    level: importLogLevelEnum('level').notNull(),
    code: varchar('code', { length: 64 }).notNull(),
    externalId: text('external_id'),
    contentItemId: uuid('content_item_id').references(() => contentItems.id, {
      onDelete: 'set null',
    }),
    /** Короткое пояснение (название ролика), до 300 символов. */
    detail: varchar('detail', { length: 300 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('import_log_created_idx').on(t.createdAt),
    index('import_log_rule_idx').on(t.ruleId, t.code, t.externalId),
  ],
);
