import type { Permission } from '@it/shared';

/** Какая вкладка нижней панели активна: побеждает самый длинный подходящий адрес. */
export function activeTab(
  items: ReadonlyArray<{ key: string; href: string; match?: readonly string[] }>,
  pathname: string,
): string | null {
  let best: { key: string; length: number } | null = null;
  for (const item of items) {
    for (const prefix of [item.href, ...(item.match ?? [])]) {
      const hit = pathname === prefix || (prefix !== '/' && pathname.startsWith(`${prefix}/`));
      if (hit && prefix.length > (best?.length ?? 0))
        best = { key: item.key, length: prefix.length };
    }
  }
  return best?.key ?? null;
}

/** Страницы плейлиста и урока открываются из «Лекций»: вкладка там остаётся выделенной. */
export const LECTURE_PAGES = ['/p', '/l'] as const;

export const inCabinet = (pathname: string): boolean =>
  pathname === '/studio' || pathname.startsWith('/studio/');

/**
 * Опросы, тесты и новости готовят и помощники (poll.create, quiz.create,
 * announcement.publish): у них есть «Добавить».
 */
export const ADD_PERMISSIONS = [
  'content.edit',
  'poll.create',
  'quiz.create',
  'announcement.publish',
] as const satisfies readonly Permission[];

/**
 * Вкладки кабинета. Они не из конструктора: слушатель их не видит. Каждую
 * показываем тому, у кого есть хотя бы одно её право: модератор видит лишь
 * «Вопросы», помощник — «Добавить» (опросы и тесты).
 * Опросы, тесты и новости лежат в «Материалах»; у помощника «Материалов» нет —
 * тогда их страницы подсвечивают «Добавить».
 */
export const CABINET_TABS = [
  { key: 'today', icon: 'home', href: '/studio', permissions: ['content.edit'] },
  {
    key: 'materials',
    icon: 'library',
    href: '/studio/materials',
    match: [
      '/studio/l',
      '/studio/playlists',
      '/studio/import',
      '/studio/trash',
      '/studio/polls',
      '/studio/tests',
      '/studio/news',
    ],
    permissions: ['content.edit'],
  },
  {
    key: 'add',
    icon: 'plus',
    href: '/studio/add',
    match: [
      '/studio/new',
      '/studio/playlists/new',
      '/studio/import/links',
      '/studio/polls/new',
      '/studio/tests/new',
      '/studio/news/new',
      // у помощника «Материалов» нет: списки опросов, тестов и новостей — здесь
      '/studio/polls',
      '/studio/tests',
      '/studio/news',
    ],
    permissions: ADD_PERMISSIONS,
  },
  {
    key: 'questions',
    icon: 'question',
    href: '/studio/questions',
    permissions: ['question.moderate'],
  },
  {
    key: 'settings',
    icon: 'settings',
    href: '/studio/settings',
    match: ['/studio/youtube'],
    permissions: ['site.configure'],
  },
] as const satisfies ReadonlyArray<{
  key: string;
  icon: string;
  href: string;
  match?: readonly string[];
  permissions: readonly Permission[];
}>;

/** Вкладка видна, если есть хотя бы одно её право. */
export const tabAllowed = (
  tab: { permissions: readonly Permission[] },
  allowed: (permission: Permission) => boolean,
): boolean => tab.permissions.some(allowed);

/**
 * Первая вкладка кабинета, которая есть у человека: туда ведёт ссылка
 * «Кабинет». Модератору — «Вопросы», помощнику — «Добавить», остальной
 * команде — «Сегодня»; null — кабинета у человека нет.
 */
export function cabinetHome(allowed: (permission: Permission) => boolean): string | null {
  return CABINET_TABS.find((tab) => tabAllowed(tab, allowed))?.href ?? null;
}
