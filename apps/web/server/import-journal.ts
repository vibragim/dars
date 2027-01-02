import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { schema, type Database } from '@it/db';

const { importLog, importRules, collections, contentItems } = schema;

/**
 * Журнал импорта для кабинета: синхронизация плейлистов и импорт по ссылкам
 * вместе, новые записи сверху. problems — только ошибки и предупреждения.
 */
export async function importJournal(
  db: Pick<Database, 'select'>,
  options: { problems?: boolean; page?: number; pageSize?: number } = {},
) {
  const pageSize = options.pageSize ?? 50;
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const rows = await db
    .select({
      id: importLog.id,
      origin: importLog.origin,
      level: importLog.level,
      code: importLog.code,
      detail: importLog.detail,
      createdAt: importLog.createdAt,
      // удалённый урок в кабинете не открыть — ссылку на него не даём
      lesson: { id: contentItems.id },
      collection: { title: collections.title },
    })
    .from(importLog)
    .leftJoin(
      contentItems,
      and(eq(contentItems.id, importLog.contentItemId), isNull(contentItems.deletedAt)),
    )
    .leftJoin(importRules, eq(importRules.id, importLog.ruleId))
    .leftJoin(collections, eq(collections.id, importRules.targetCollectionId))
    .where(options.problems ? ne(importLog.level, 'info') : undefined)
    .orderBy(desc(importLog.createdAt), desc(importLog.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);
  return { entries: rows.slice(0, pageSize), more: rows.length > pageSize };
}

export type JournalEntry = Awaited<ReturnType<typeof importJournal>>['entries'][number];
