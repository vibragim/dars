import { sql } from 'drizzle-orm';
import { jsonb, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { LOCALES, type LocalizedText } from '@it/shared';

export type { LocalizedText };

/** Первичный ключ UUID v7: упорядочен по времени, удобен для индексов. */
export const id = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7());

export const localized = (name: string) => jsonb(name).$type<LocalizedText>();

export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const createdAt = () => tstz('created_at').notNull().defaultNow();
export const updatedAt = () =>
  tstz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
export const deletedAt = () => tstz('deleted_at');

/**
 * Проверка, что в jsonb есть непустой текст хотя бы на одном языке. Наличие
 * текста на основном языке сайта проверяет сервисный слой: CHECK не видит настроек.
 */
export const hasText = (column: AnyPgColumn) => {
  const anyLocale = sql.join(
    LOCALES.map(
      (locale) => sql`coalesce(${column} ->> ${sql.raw(`'${locale}'`)}, '') ~ '[^[:space:]]'`,
    ),
    sql` OR `,
  );
  return sql`jsonb_typeof(${column}) = 'object' AND (${anyLocale})`;
};

/**
 * Текст хранится без пробелов и переносов по краям (сайт обрезает его через trim)
 * и укладывается в пределы по числу символов.
 */
export const trimmedLength = (column: AnyPgColumn, min: number, max: number) =>
  sql`${column} = btrim(${column}, E' \\t\\n\\r\\f\\x0B') AND char_length(${column}) BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`;
