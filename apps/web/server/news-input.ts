import { z } from 'zod';
import { LIVE_PLATFORMS } from '@/lib/news-limits';

/**
 * Тело запроса кабинета для записи «Новостей». Пределы — с запасом на пробелы
 * и переносы: точные проверяет сервис (NEWS_LIMITS).
 */
export const NewsBody = z.object({
  kind: z.enum(['announcement', 'live']),
  title: z.string().max(1000),
  body: z.string().max(20_000),
  link: z.string().max(2000).nullable(),
  /** Эфир: день (ГГГГ-ММ-ДД) и время (ЧЧ:ММ) начала по времени сайта. */
  startsOn: z.string().max(10).nullable(),
  startsTime: z.string().max(5).nullable(),
  platform: z.enum(LIVE_PLATFORMS).nullable(),
});
