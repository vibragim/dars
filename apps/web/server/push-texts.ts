import { isolate, type MailLocale } from './mail/templates';
import type { LivePlatform } from '../lib/news-limits';

/** Тексты push-уведомлений на языке получателя (ADR 0020). */
type PushWords = {
  /** Как на сайте (news.platforms в messages). */
  platform: Record<LivePlatform, string>;
  updated: (title: string) => string;
  liveNow: string;
  lessonsAndTests: (lessons: number, tests: number) => string;
  newLesson: string;
  newLessons: (count: number) => string;
  lesson: (title: string, collection: string) => string;
  reviewOne: string;
  reviewMany: string;
};

const PLATFORM = {
  telegram: 'Telegram',
  youtube: 'YouTube',
  vk: 'VK',
  zoom: 'Zoom',
  instagram: 'Instagram',
};

export const PUSH_TEXTS: Record<MailLocale, PushWords> = {
  ru: {
    platform: { ...PLATFORM, other: 'Онлайн' },
    updated: (title) => `Изменения: ${title}`,
    liveNow: 'Эфир идёт',
    lessonsAndTests: (lessons, tests) =>
      `Новых уроков: ${lessons} · пора повторить тестов: ${tests}`,
    newLesson: 'Новый урок',
    newLessons: (count) => `Новые уроки: ${count}`,
    lesson: (title, collection) => `${title} — ${collection}`,
    reviewOne: 'Пора повторить тест',
    reviewMany: 'Пора повторить тесты',
  },
  // Черновой перевод: его должен вычитать носитель языка.
  ar: {
    platform: {
      telegram: 'تيليجرام',
      youtube: 'يوتيوب',
      vk: 'VK',
      zoom: 'زووم',
      instagram: 'إنستغرام',
      other: 'عبر الإنترنت',
    },
    updated: (title) => `تعديل: ${isolate(title)}`,
    liveNow: 'البث جارٍ الآن',
    lessonsAndTests: (lessons, tests) => `الدروس الجديدة: ${lessons} · اختبارات للمراجعة: ${tests}`,
    newLesson: 'درس جديد',
    newLessons: (count) => `الدروس الجديدة: ${count}`,
    lesson: (title, collection) => `${isolate(title)} — ${isolate(collection)}`,
    reviewOne: 'حان وقت مراجعة الاختبار',
    reviewMany: 'حان وقت مراجعة الاختبارات',
  },
};
