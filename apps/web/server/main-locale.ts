import { eq } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import type { Locale } from '@it/shared';

/**
 * Основной язык сайта — для сервисов без контекста запроса (импорт, кабинет):
 * на нём сохраняются названия и описания из площадок и из форм кабинета.
 */
export async function mainLocale(db: Pick<Database, 'select'>): Promise<Locale> {
  const rows = await db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, 'site.locales'));
  return parseSiteSettings(rows)['site.locales'].default;
}
