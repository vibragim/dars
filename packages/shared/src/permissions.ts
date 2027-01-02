/**
 * Роли и матрица прав (раздел 8 пакета продукта).
 *
 * Это единственный источник правды о правах: сервер проверяет `can()` в каждом
 * обработчике, а интерфейс только скрывает недоступные кнопки. Любое изменение
 * матрицы сопровождается изменением эталона в permissions.test.ts.
 */

export const ROLES = [
  'teacher', // преподаватель, «Владелец» в пакете продукта
  'admin', // технический администратор (разработчик)
  'editor',
  'moderator',
  'assistant', // помощник по обучению
  'listener',
  'guest', // без входа
] as const;
export type Role = (typeof ROLES)[number];

/** Роли команды: вход только с TOTP. */
export const STAFF_ROLES = [
  'teacher',
  'admin',
  'editor',
  'moderator',
  'assistant',
] as const satisfies readonly Role[];
export type StaffRole = (typeof STAFF_ROLES)[number];

const SIGNED_IN: readonly Role[] = [
  'teacher',
  'admin',
  'editor',
  'moderator',
  'assistant',
  'listener',
];

const MATRIX = {
  'content.view_published': [...SIGNED_IN, 'guest'],
  'progress.sync': SIGNED_IN,
  'question.ask': SIGNED_IN,
  'quiz.take': SIGNED_IN,
  'poll.vote': SIGNED_IN,
  'bookmark.manage': SIGNED_IN,
  // Свои уведомления: настройки, push в браузере, «Следить за плейлистом» (ADR 0020).
  'notify.subscribe': SIGNED_IN,

  // Материалы: загрузка, правка, импорт (черновики). Публикует только teacher.
  'content.edit': ['teacher', 'admin', 'editor'],
  'import.manage': ['teacher', 'admin', 'editor'],
  'content.publish': ['teacher'],
  'ai_draft.approve': ['teacher'],
  'content.trash': ['teacher'],
  'content.trash_own_draft': ['teacher', 'editor'],

  'announcement.publish': ['teacher', 'editor', 'assistant'],
  'question.answer': ['teacher'],
  'question.moderate': ['teacher', 'moderator'],
  // editor и assistant создают тесты на проверку, публикует teacher.
  'quiz.create': ['teacher', 'editor', 'assistant'],
  'quiz.publish': ['teacher'],
  // assistant создаёт опросы на проверку, editor публикует сам.
  'poll.create': ['teacher', 'editor', 'assistant'],
  'poll.publish': ['teacher', 'editor'],
  'analytics.view': ['teacher', 'admin', 'editor', 'assistant'],
  'notify.broadcast': ['teacher'],

  // Конструктор (оформление, вкладки, модули), команда, настройки сервера.
  'site.configure': ['teacher', 'admin'],
  'team.manage': ['teacher', 'admin'],
  'settings.manage': ['teacher', 'admin'],
  'archive.export': ['teacher'],
  'audit.read': ['teacher', 'admin'],

  // Связь «вопрос → автор» не раскрывается никому. Право существует, чтобы
  // это правило было явным и проверялось тестом; выдать его нельзя.
  'question.view_author': [],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof MATRIX;
export const PERMISSIONS = Object.keys(MATRIX) as Permission[];

const GRANTS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(MATRIX).map(([permission, roles]) => [permission, new Set<string>(roles)]),
);

export function can(role: Role, permission: Permission): boolean {
  return GRANTS.get(permission)?.has(role) ?? false;
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function requiresMfa(role: Role): boolean {
  return (STAFF_ROLES as readonly Role[]).includes(role);
}
