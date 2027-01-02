import type { LocalizedText } from '@it/shared';

/**
 * Начальная конфигурация конструктора. После первого запуска всё это
 * редактируется в кабинете; сид не перезаписывает изменённые значения.
 * Чеченские и арабские подписи — черновые, их проверит преподаватель.
 */
export const DEFAULT_NAV: ReadonlyArray<{
  key: string;
  label: LocalizedText;
  icon: string;
  href: string;
  isDefault?: boolean;
}> = [
  {
    key: 'home',
    label: { ru: 'Главная', ce: 'Коьрта', ar: 'الرئيسية' },
    icon: 'home',
    href: '/',
    isDefault: true,
  },
  {
    key: 'lectures',
    label: { ru: 'Лекции', ce: 'Лекцеш', ar: 'المحاضرات' },
    icon: 'library',
    href: '/lectures',
  },
  {
    key: 'questions',
    label: { ru: 'Вопросы', ce: 'Хаттарш', ar: 'الأسئلة' },
    icon: 'question',
    href: '/questions',
  },
  {
    key: 'news',
    label: { ru: 'Новости', ce: 'Керланаш', ar: 'الأخبار' },
    icon: 'news',
    href: '/news',
  },
];

export const DEFAULT_SECTIONS: ReadonlyArray<{
  key: string;
  kind: 'playlists' | 'videos' | 'shorts' | 'audio';
  label: LocalizedText;
}> = [
  {
    key: 'playlists',
    kind: 'playlists',
    label: { ru: 'Плейлисты', ce: 'Плейлисташ', ar: 'قوائم التشغيل' },
  },
  { key: 'videos', kind: 'videos', label: { ru: 'Видео', ce: 'Видео', ar: 'الفيديو' } },
  { key: 'shorts', kind: 'shorts', label: { ru: 'Shorts', ce: 'Shorts', ar: 'مقاطع قصيرة' } },
  { key: 'audio', kind: 'audio', label: { ru: 'Аудио', ce: 'Аудио', ar: 'الصوتيات' } },
];

/**
 * Блоки Главной. Решение владельца 23.12.2026: «Продолжить» и «Что нового».
 * Отдельных блоков эфира, опроса и объявления нет: в этапе 4 они появятся
 * внутри «Что нового» (тип new_episodes), вместе с новыми уроками циклов.
 * «Продолжить» — по карточке на цикл, поэтому до 6 карточек.
 */
export const DEFAULT_HOME_BLOCKS: ReadonlyArray<{
  type: 'continue' | 'start_here' | 'new_episodes' | 'new_for_you';
  title: LocalizedText;
  itemLimit: number;
}> = [
  { type: 'continue', title: { ru: 'Продолжить' }, itemLimit: 6 },
  { type: 'start_here', title: { ru: 'С чего начать' }, itemLimit: 3 },
  { type: 'new_episodes', title: { ru: 'Что нового' }, itemLimit: 10 },
  { type: 'new_for_you', title: { ru: 'Новое для вас' }, itemLimit: 10 },
];

export const DEFAULT_FEATURE_FLAGS = [
  { key: 'questions', enabled: true, description: 'Вопросы слушателей' },
  { key: 'polls', enabled: true, description: 'Опросы' },
  { key: 'quizzes', enabled: true, description: 'Тесты' },
  { key: 'downloads', enabled: true, description: 'Скачивание аудио' },
  { key: 'live', enabled: true, description: 'Анонсы эфиров' },
  { key: 'news', enabled: true, description: 'Новости' },
  { key: 'ai', enabled: false, description: 'ИИ-помощник (пока не разрабатывается)' },
] as const satisfies ReadonlyArray<{ key: string; enabled: boolean; description: string }>;

/** Технические настройки, общие для всех сайтов. Всё личное — в профиле. */
export const DEFAULT_SETTINGS: Record<string, unknown> = {};
