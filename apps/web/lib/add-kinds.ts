import type { Permission } from '@it/shared';

/**
 * Всё, что можно добавить в кабинете: один список для экрана «Что добавить?» и
 * панели преподавателя на Главной. Чтобы включить новый вид, поставьте ему href:
 * пока его нет, на экране стоит неактивная строка «Скоро».
 * Тексты — в messages, раздел cabinet.add, под тем же ключом.
 */
export type AddKind = {
  key:
    'video' | 'audio' | 'youtube' | 'poll' | 'quiz' | 'questions' | 'playlist' | 'files' | 'news';
  group: 'lesson' | 'talk' | 'more';
  icon: string;
  href: string | null;
  /** Добавляется прямо на экране «Что добавить?», отдельной страницы нет. */
  here?: true;
  permission: Permission;
};

export const ADD_GROUPS = ['lesson', 'talk', 'more'] as const satisfies ReadonlyArray<
  AddKind['group']
>;

export const ADD_KINDS: readonly AddKind[] = [
  {
    key: 'video',
    group: 'lesson',
    icon: 'play',
    href: '/studio/add',
    here: true,
    permission: 'import.manage',
  },
  {
    key: 'audio',
    group: 'lesson',
    icon: 'headphones',
    href: '/studio/add',
    here: true,
    permission: 'content.edit',
  },
  {
    key: 'youtube',
    group: 'lesson',
    icon: 'link',
    href: '/studio/youtube',
    permission: 'import.manage',
  },
  {
    key: 'poll',
    group: 'talk',
    icon: 'poll',
    href: '/studio/polls/new',
    permission: 'poll.create',
  },
  {
    key: 'quiz',
    group: 'talk',
    icon: 'check',
    href: '/studio/tests/new',
    permission: 'quiz.create',
  },
  {
    key: 'questions',
    group: 'talk',
    icon: 'question',
    href: '/studio/questions',
    permission: 'question.answer',
  },
  {
    key: 'playlist',
    group: 'more',
    icon: 'library',
    href: '/studio/playlists/new',
    permission: 'content.edit',
  },
  {
    key: 'files',
    group: 'more',
    icon: 'file',
    href: '/studio/materials',
    permission: 'content.edit',
  },
  {
    key: 'news',
    group: 'more',
    icon: 'news',
    href: '/studio/news/new',
    permission: 'announcement.publish',
  },
];

/** Что из списка доступно человеку. */
export const addKinds = (allowed: (permission: Permission) => boolean): AddKind[] =>
  ADD_KINDS.filter((k) => allowed(k.permission));
