import { and, eq, isNull, sql } from 'drizzle-orm';
import { schema } from '@it/db';

const { sections, collections, collectionItems, contentItems } = schema;

/*
 * Что видит слушатель — одни правила для библиотеки, «Следить» и уведомлений
 * (ADR 0020): о скрытом уроке или плейлисте не сообщаем и следить за ним не даём.
 */

/** Раздел виден (или материал вне раздела). Скрытый раздел прячет и своё содержимое. */
export const inVisibleSection = (
  sectionId: typeof contentItems.sectionId | typeof collections.sectionId,
) =>
  sql`(${sectionId} IS NULL OR EXISTS (SELECT 1 FROM ${sections} WHERE ${sections.id} = ${sectionId} AND ${sections.visible}))`;

export const visibleItem = and(
  eq(contentItems.status, 'published'),
  isNull(contentItems.deletedAt),
  inVisibleSection(contentItems.sectionId),
);
/**
 * Плейлист виден слушателю: опубликован, не удалён, раздел виден и в нём есть
 * хотя бы один видимый урок. Пустой плейлист (например, созданный синхронизацией
 * с черновиками) не показывается ни в списках, ни по ссылке, ни в поиске.
 */
export const visibleCollection = and(
  eq(collections.status, 'published'),
  isNull(collections.deletedAt),
  inVisibleSection(collections.sectionId),
  sql`EXISTS (SELECT 1 FROM ${collectionItems} vc_ci
    JOIN ${contentItems} vc_i ON vc_i.id = vc_ci.content_item_id
    WHERE vc_ci.collection_id = ${collections.id}
      AND vc_i.status = 'published' AND vc_i.deleted_at IS NULL
      AND (vc_i.section_id IS NULL OR EXISTS (
        SELECT 1 FROM ${sections} vc_s WHERE vc_s.id = vc_i.section_id AND vc_s.visible)))`,
);
