import { sql } from 'drizzle-orm';
import { TELEGRAM_POST_URL } from '@it/shared';
import {
  type AnyPgColumn,
  bigint,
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
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, deletedAt, hasText, id, localized, tstz, updatedAt } from './common';
import {
  collectionKindEnum,
  contentSourceEnum,
  contentStatusEnum,
  contentTypeEnum,
  mediaFormatEnum,
  mediaKindEnum,
  mediaStatusEnum,
  sectionKindEnum,
} from './enums';
import { users } from './users';

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: id(),
    kind: mediaKindEnum('kind').notNull(),
    storageKey: text('storage_key').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    checksumSha256: text('checksum_sha256'),
    durationSec: integer('duration_sec'),
    width: integer('width'),
    height: integer('height'),
    status: mediaStatusEnum('status').notNull().default('uploaded'),
    /** Имя файла у загрузившего — только для кабинета, слушателям не показывается. */
    originalName: varchar('original_name', { length: 255 }),
    /** Незавершённая загрузка частями в S3 (multipart upload id). */
    uploadId: text('upload_id'),
    /** Готовый к прослушиванию файл после обработки (нормализация громкости, AAC). */
    playbackKey: text('playback_key'),
    /** Размер готового файла — для RSS (enclosure length). */
    playbackBytes: bigint('playback_bytes', { mode: 'number' }),
    /** Обработка: число попыток, до какого времени задача занята, текст ошибки без личных данных. */
    attempts: smallint('attempts').notNull().default(0),
    lockedUntil: tstz('locked_until'),
    processingError: varchar('processing_error', { length: 500 }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('media_assets_storage_key_uq').on(t.storageKey),
    check('media_assets_size_positive', sql`${t.sizeBytes} >= 0`),
    check(
      'media_assets_ready_playable',
      sql`${t.status} <> 'ready' OR ${t.kind} NOT IN ('audio', 'video') OR ${t.playbackKey} IS NOT NULL`,
    ),
    check('media_assets_attempts_range', sql`${t.attempts} BETWEEN 0 AND 10`),
    index('media_assets_queue_idx')
      .on(t.status, t.createdAt)
      .where(sql`${t.status} IN ('uploaded', 'processing')`),
  ],
);

/**
 * Разделы «Лекций» (Плейлисты, Видео, Shorts, Аудио). Названия и порядок
 * меняются в конструкторе, ключ раздела стабилен.
 */
export const sections = pgTable(
  'sections',
  {
    id: id(),
    key: text('key').notNull().unique(),
    kind: sectionKindEnum('kind').notNull(),
    navKey: text('nav_key').notNull(), // вкладка, в которой показан раздел
    label: localized('label').notNull(),
    position: integer('position').notNull(),
    visible: boolean('visible').notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [check('sections_label_text', hasText(t.label))],
);

export const collections = pgTable(
  'collections',
  {
    id: id(),
    kind: collectionKindEnum('kind').notNull(),
    sectionId: uuid('section_id').references(() => sections.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull(),
    title: localized('title').notNull(),
    description: localized('description'),
    isBook: boolean('is_book').notNull().default(false),
    coverAssetId: uuid('cover_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    pdfAssetId: uuid('pdf_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    externalSource: contentSourceEnum('external_source'),
    externalId: text('external_id'),
    externalUrl: text('external_url'),
    position: integer('position').notNull().default(0),
    status: contentStatusEnum('status').notNull().default('draft'),
    /**
     * Цикл завершён (отметил кто-то из команды): его уроки больше не попадают
     * в «Что нового» на Главной. null — цикл идёт.
     */
    finishedAt: tstz('finished_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    /** Для поиска: название и описание на всех языках, нормализованные (см. миграцию 0004). */
    searchText: text('search_text').generatedAlwaysAs(
      sql`search_normalize(localized_values(title) || ' ' || localized_values(description))`,
    ),
  },
  (t) => [
    uniqueIndex('collections_slug_uq').on(t.slug),
    index('collections_search_idx').using('gin', sql`${t.searchText} gin_trgm_ops`),
    uniqueIndex('collections_external_uq')
      .on(t.externalSource, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index('collections_section_idx').on(t.sectionId, t.position),
    check('collections_title_text', hasText(t.title)),
    // «Цикл завершён» бывает только у плейлиста или аудиосерии (ADR 0012)
    check(
      'collections_finished_cycle',
      sql`${t.finishedAt} IS NULL OR ${t.kind} IN ('playlist', 'audio_series')`,
    ),
  ],
);

/**
 * Урок, который команда убрала из плейлиста. Синхронизация и начальное наполнение
 * его туда не возвращают; когда урок снова кладут в плейлист,
 * запись стирает триггер collection_items_clear_exclusion.
 */
export const collectionExclusions = pgTable(
  'collection_exclusions',
  {
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references((): AnyPgColumn => contentItems.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.contentItemId] })],
);

export const contentItems = pgTable(
  'content_items',
  {
    id: id(),
    type: contentTypeEnum('type').notNull(),
    format: mediaFormatEnum('format'),
    sectionId: uuid('section_id').references(() => sections.id, { onDelete: 'restrict' }),
    slug: text('slug').notNull(),
    title: localized('title').notNull(),
    description: localized('description'),
    languages: text('languages')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: contentStatusEnum('status').notNull().default('draft'),
    publishedAt: tstz('published_at'),
    durationSec: integer('duration_sec'),
    source: contentSourceEnum('source').notNull().default('upload'),
    externalId: text('external_id'),
    externalUrl: text('external_url'),
    /** Встраиваемый плеер VK Видео или Rutube, если найдена пара. */
    embedUrl: text('embed_url'),
    /**
     * Аудио урока в Telegram: ссылка на пост открытого канала (ADR 0016).
     * Слушатель видит её на вкладке «Аудио», если у урока нет своего файла.
     */
    audioLink: text('audio_link'),
    mediaAssetId: uuid('media_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    coverAssetId: uuid('cover_asset_id').references(() => mediaAssets.id, { onDelete: 'set null' }),
    thumbnailUrl: text('thumbnail_url'),
    /** Часть книги: глава и страницы PDF. */
    bookChapter: varchar('book_chapter', { length: 200 }),
    pageFrom: integer('page_from'),
    pageTo: integer('page_to'),
    verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'restrict' }),
    verifiedAt: tstz('verified_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    /** Для поиска: название, описание и глава книги, нормализованные (см. миграцию 0004). */
    searchText: text('search_text').generatedAlwaysAs(
      sql`search_normalize(localized_values(title) || ' ' || localized_values(description) || ' ' || coalesce(book_chapter, ''))`,
    ),
  },
  (t) => [
    uniqueIndex('content_items_slug_uq').on(t.slug),
    index('content_items_search_idx').using('gin', sql`${t.searchText} gin_trgm_ops`),
    uniqueIndex('content_items_external_uq')
      .on(t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index('content_items_feed_idx').on(t.status, t.publishedAt),
    index('content_items_section_idx').on(t.sectionId, t.publishedAt),
    check('content_items_title_text', hasText(t.title)),
    // У лекции, короткого видео и записи эфира есть основной формат (аудио из Telegram
    // к видеоуроку — в audio_link, ADR 0016); статья и документ — без формата.
    check(
      'content_items_format_by_type',
      sql`(${t.type} IN ('lesson', 'short', 'live_recording')) = (${t.format} IS NOT NULL)`,
    ),
    check('content_items_short_is_video', sql`${t.type} <> 'short' OR ${t.format} = 'video'`),
    check(
      'content_items_pages',
      sql`${t.pageFrom} IS NULL OR ${t.pageTo} IS NULL OR ${t.pageFrom} <= ${t.pageTo}`,
    ),
    check('content_items_duration', sql`${t.durationSec} IS NULL OR ${t.durationSec} >= 0`),
    // Плеер VK Видео или Rutube — только их адреса встраивания, без лишних символов:
    // адрес попадает в iframe у слушателя (дублирует проверку embedFor, ADR 0011).
    check(
      'content_items_embed_url',
      sql`${t.embedUrl} IS NULL OR ${t.embedUrl} ~ '^https://(vk\\.com|vk\\.ru|vkvideo\\.ru)/video_ext\\.php\\?[A-Za-z0-9=&_.-]{1,255}$' OR ${t.embedUrl} ~ '^https://rutube\\.ru/play/embed/[0-9a-f]{32}/?(\\?p=[A-Za-z0-9_-]{1,100})?$'`,
    ),
    // Ссылка на аудио — только приведённый вид https://t.me/<канал>/<пост>: адрес
    // попадает в ссылку у слушателя (дублирует разбор telegramPost, ADR 0016).
    check(
      'content_items_audio_link',
      sql`${t.audioLink} IS NULL OR ${t.audioLink} ~ ${sql.raw(`'${TELEGRAM_POST_URL}'`)}`,
    ),
    // аудио бывает у лекции и записи эфира; у Shorts, статьи и документа — нет
    check(
      'content_items_audio_link_type',
      sql`${t.audioLink} IS NULL OR ${t.type} IN ('lesson', 'live_recording')`,
    ),
    // Опубликованное всегда подтверждено; что подтвердил именно teacher, проверяет триггер.
    check(
      'content_items_published_verified',
      sql`${t.status} <> 'published' OR (${t.verifiedBy} IS NOT NULL AND ${t.verifiedAt} IS NOT NULL AND ${t.publishedAt} IS NOT NULL)`,
    ),
  ],
);

export const collectionItems = pgTable(
  'collection_items',
  {
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.contentItemId] }),
    index('collection_items_order_idx').on(t.collectionId, t.position),
    index('collection_items_item_idx').on(t.contentItemId),
  ],
);

/** Главы урока. Публикует только teacher (verified_by). */
export const chapters = pgTable(
  'chapters',
  {
    id: id(),
    contentItemId: uuid('content_item_id')
      .notNull()
      .references(() => contentItems.id, { onDelete: 'cascade' }),
    startSec: integer('start_sec').notNull(),
    title: localized('title').notNull(),
    pageFrom: integer('page_from'),
    pageTo: integer('page_to'),
    verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'restrict' }),
    verifiedAt: tstz('verified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('chapters_item_start_uq').on(t.contentItemId, t.startSec),
    check('chapters_start_nonneg', sql`${t.startSec} >= 0`),
    check('chapters_title_text', hasText(t.title)),
  ],
);

/**
 * Материалы урока или плейлиста: PDF и Word (ADR 0013). Владелец ровно один —
 * урок или плейлист. Файл на странице слушателя — это публикация, поэтому
 * слушатель видит только материал, подтверждённый преподавателем (verified_by);
 * подтверждённый материал меняет только преподаватель (оба правила — и в
 * сервисе, и в триггере БД).
 */
export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    contentItemId: uuid('content_item_id').references(() => contentItems.id, {
      onDelete: 'cascade',
    }),
    collectionId: uuid('collection_id').references(() => collections.id, { onDelete: 'cascade' }),
    mediaAssetId: uuid('media_asset_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'restrict' }),
    title: localized('title').notNull(),
    position: integer('position').notNull(),
    verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'restrict' }),
    verifiedAt: tstz('verified_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('attachments_media_uq').on(t.mediaAssetId),
    index('attachments_item_idx')
      .on(t.contentItemId, t.position)
      .where(sql`${t.contentItemId} IS NOT NULL`),
    index('attachments_collection_idx')
      .on(t.collectionId, t.position)
      .where(sql`${t.collectionId} IS NOT NULL`),
    check(
      'attachments_one_owner',
      sql`(${t.contentItemId} IS NULL) <> (${t.collectionId} IS NULL)`,
    ),
    check('attachments_verified_pair', sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL)`),
    check('attachments_title_text', hasText(t.title)),
    check('attachments_position', sql`${t.position} >= 1`),
  ],
);
