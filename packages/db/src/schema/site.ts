import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, hasText, id, localized, tstz, updatedAt } from './common';
import { configStatusEnum, homeBlockTypeEnum } from './enums';
import { users } from './users';

/**
 * Конструктор сайта: всё, что видит слушатель, берётся отсюда, а не из кода.
 */

/** Настройки ключ-значение: название, соцсети, оформление, правила бейджей. */
export const siteSettings = pgTable('site_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: updatedAt(),
});

/** Вкладки нижней панели. Видимых от 3 до 5 — проверяет триггер. */
export const navItems = pgTable(
  'nav_items',
  {
    key: text('key').primaryKey(),
    label: localized('label').notNull(),
    icon: text('icon').notNull(),
    href: text('href').notNull(),
    position: integer('position').notNull(),
    visible: boolean('visible').notNull().default(true),
    isDefault: boolean('is_default').notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('nav_items_label_text', hasText(t.label)),
    check('nav_items_href_internal', sql`${t.href} ~ '^/[a-z0-9/_-]*$'`),
    check('nav_items_default_visible', sql`NOT ${t.isDefault} OR ${t.visible}`),
    uniqueIndex('nav_items_single_default_uq')
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);

export const homeBlocks = pgTable(
  'home_blocks',
  {
    id: id(),
    type: homeBlockTypeEnum('type').notNull(),
    title: localized('title'),
    position: integer('position').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    itemLimit: integer('item_limit').notNull().default(10),
    /** Параметры блока, например id трёх книг для «С чего начать». */
    params: jsonb('params')
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedAt: updatedAt(),
  },
  (t) => [check('home_blocks_limit', sql`${t.itemLimit} BETWEEN 1 AND 50`)],
);

/** Тексты интерфейса; значения по умолчанию — в файлах переводов. */
export const uiStrings = pgTable('ui_strings', {
  key: text('key').primaryKey(),
  value: localized('value').notNull(),
  updatedAt: updatedAt(),
});

export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull(),
  description: text('description'),
  updatedAt: updatedAt(),
});

/** Страницы «О преподавателе», «Контакты» и т. п.; блоки — без произвольного HTML. */
export const pages = pgTable(
  'pages',
  {
    id: id(),
    slug: text('slug').notNull().unique(),
    title: localized('title').notNull(),
    published: boolean('published').notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [check('pages_title_text', hasText(t.title))],
);

export const pageBlocks = pgTable(
  'page_blocks',
  {
    id: id(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // text | image | video | button
    position: integer('position').notNull(),
    data: jsonb('data').notNull(),
  },
  (t) => [
    index('page_blocks_page_idx').on(t.pageId, t.position),
    check('page_blocks_type', sql`${t.type} IN ('text', 'image', 'video', 'button')`),
  ],
);

/** Старые адреса после переименования продолжают работать. */
export const slugRedirects = pgTable(
  'slug_redirects',
  {
    entity: text('entity').notNull(), // content | collection | page
    oldSlug: text('old_slug').notNull(),
    newSlug: text('new_slug').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.entity, t.oldSlug] }),
    check('slug_redirects_not_self', sql`${t.oldSlug} <> ${t.newSlug}`),
  ],
);

/** Версии конфигурации: черновик → публикация, откат на любую версию. */
export const configVersions = pgTable(
  'config_versions',
  {
    id: id(),
    entity: text('entity').notNull(),
    data: jsonb('data').notNull(),
    status: configStatusEnum('status').notNull().default('draft'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    publishedAt: tstz('published_at'),
  },
  (t) => [index('config_versions_entity_idx').on(t.entity, t.createdAt)],
);
