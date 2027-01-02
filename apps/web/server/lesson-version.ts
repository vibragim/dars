import { createHash } from 'node:crypto';
import { schema } from '@it/db';
import type { LocalizedText } from '@it/shared';

const { contentItems } = schema;

/** Что преподаватель проверяет перед публикацией: текст, обложка и то, что в уроке проиграется. */
export const versionColumns = {
  title: contentItems.title,
  description: contentItems.description,
  mediaAssetId: contentItems.mediaAssetId,
  source: contentItems.source,
  externalId: contentItems.externalId,
  embedUrl: contentItems.embedUrl,
  audioLink: contentItems.audioLink,
  coverAssetId: contentItems.coverAssetId,
};

type Versioned = {
  title: LocalizedText;
  description: LocalizedText | null;
  mediaAssetId: string | null;
  source: string;
  externalId: string | null;
  embedUrl: string | null;
  audioLink: string | null;
  coverAssetId: string | null;
};

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22);

/** Порядок ключей не важен: одинаковый текст — одинаковая версия. */
const texts = (text: LocalizedText | null) =>
  Object.entries(text ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));

/**
 * Версия урока (ADR 0025): меняется вместе с тем, что увидит и услышит слушатель,
 * но не от служебных полей — длительности, даты, обработки файла.
 */
export const lessonVersion = (row: Versioned): string =>
  digest([
    texts(row.title),
    texts(row.description),
    row.mediaAssetId,
    row.source,
    row.externalId,
    row.embedUrl,
    row.audioLink,
    row.coverAssetId,
  ]);

/** Версия набора уроков — для «Показать все готовые». */
export const lessonsVersion = (lessons: Array<{ id: string; seen: string }>): string =>
  digest(lessons.map((l) => [l.id, l.seen]));
