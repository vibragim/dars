import { pgEnum } from 'drizzle-orm/pg-core';
import { LOCALES, ROLES } from '@it/shared';

export const roleEnum = pgEnum('role', ROLES);
export const localeEnum = pgEnum('locale', LOCALES);
export const userStatusEnum = pgEnum('user_status', ['active', 'blocked']);
export const authProviderEnum = pgEnum('auth_provider', ['email', 'vk', 'yandex']);
export const emailTokenPurposeEnum = pgEnum('email_token_purpose', [
  'verify',
  'reset',
  'unlock', // снять паузу после чужих неверных паролей
]);

export const contentTypeEnum = pgEnum('content_type', [
  'lesson', // лекция или урок книги
  'short', // короткое вертикальное видео
  'article',
  'document', // PDF и другие материалы
  'live_recording', // запись эфира
]);
/**
 * Основной формат урока: видео (встроенный плеер) или аудио (свой файл).
 * Аудио из Telegram к видеоуроку — отдельное поле audio_link (ADR 0016).
 */
export const mediaFormatEnum = pgEnum('media_format', ['video', 'audio']);
export const contentStatusEnum = pgEnum('content_status', [
  'draft',
  'review',
  'scheduled',
  'published',
  'archived',
]);
export const contentSourceEnum = pgEnum('content_source', [
  'upload',
  'youtube',
  'telegram',
  'vk',
  'rutube',
  'instagram',
]);
export const collectionKindEnum = pgEnum('collection_kind', [
  'playlist', // как на YouTube-канале; книга помечается is_book
  'audio_series', // серия аудиолекций из Telegram
  'course',
  'collection',
]);
/** document — Word (.docx); проверяется по содержимому файла, как и pdf (ADR 0013). */
export const mediaKindEnum = pgEnum('media_kind', ['video', 'audio', 'pdf', 'image', 'document']);
export const mediaStatusEnum = pgEnum('media_status', [
  'uploading', // файл ещё загружается частями (можно продолжить после обрыва)
  'uploaded',
  'processing',
  'ready',
  'failed',
]);

/** Разделы вкладки «Лекции» повторяют YouTube-канал. */
export const sectionKindEnum = pgEnum('section_kind', ['playlists', 'videos', 'shorts', 'audio']);
/**
 * Блоки Главной. live_now, poll и announcement больше не создаются (ADR 0012):
 * эфиры, опросы и объявления — записи внутри «Что нового» (new_episodes).
 * Значения остаются в типе: из enum Postgres их не удалить без пересоздания.
 */
export const homeBlockTypeEnum = pgEnum('home_block_type', [
  'continue',
  'start_here',
  'new_for_you',
  'new_episodes',
  'live_now',
  'poll',
  'announcement',
  'selection',
]);
export const configStatusEnum = pgEnum('config_status', ['draft', 'published']);

/** Вопрос преподавателю (ADR 0018): новый, отвечен (есть answer_id) или отклонён модератором. */
export const questionStatusEnum = pgEnum('question_status', ['new', 'answered', 'rejected']);
/**
 * Ответ виден всем (с номером и адресом /q/<номер>) или только авторам связанных
 * вопросов. Снятый с публикации ответ становится private, но номер сохраняет.
 */
export const answerVisibilityEnum = pgEnum('answer_visibility', ['public', 'private']);
/** Опрос и тест (ADR 0019): черновик видит только команда, опубликованный — все. */
export const postStatusEnum = pgEnum('post_status', ['draft', 'published']);
/** Запись «Новостей» (ADR 0020): объявление (в том числе расписание) или анонс эфира. */
export const newsKindEnum = pgEnum('news_kind', ['announcement', 'live']);
/** Где идёт эфир: ссылка ведёт туда. */
export const livePlatformEnum = pgEnum('live_platform', [
  'telegram',
  'youtube',
  'vk',
  'zoom',
  'instagram',
  'other',
]);
/** Уведомление: об одной записи «Новостей» или ежедневная сводка (новые уроки, повторение). */
export const notificationKindEnum = pgEnum('notification_kind', ['news', 'digest']);
