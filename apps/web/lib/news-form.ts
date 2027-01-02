import type { LivePlatform } from './news-limits';

/** Объявление (новость, расписание) или анонс эфира. */
export type NewsKind = 'announcement' | 'live';

/**
 * Форма записи «Новостей» в кабинете: то, что вводит человек, до проверки
 * сервисом. Здесь, а не в мастере: страницы сервера собирают из этого
 * начальное состояние, а из модуля «use client» сервер функций не вызывает.
 */
export type NewsForm = {
  kind: NewsKind;
  title: string;
  body: string;
  link: string;
  /** Эфир: день (ГГГГ-ММ-ДД) и время (ЧЧ:ММ) начала по времени сайта. */
  startsOn: string;
  startsTime: string;
  platform: LivePlatform | '';
};

export const emptyNews = (kind: NewsKind): NewsForm => ({
  kind,
  title: '',
  body: '',
  link: '',
  startsOn: '',
  startsTime: '',
  platform: '',
});
