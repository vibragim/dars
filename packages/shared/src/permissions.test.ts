import { describe, expect, it } from 'vitest';
import {
  can,
  PERMISSIONS,
  ROLES,
  STAFF_ROLES,
  requiresMfa,
  type Permission,
  type Role,
} from './permissions';

/**
 * Матрица прав из раздела 8 пакета продукта. Каждая ячейка проверяется явно:
 * таблица ниже — единственный эталон, код должен с ней совпадать.
 * T = teacher (владелец), A = admin (технический), E = editor, M = moderator,
 * S = assistant, L = listener, G = guest.
 */
const Y = true;
const N = false;
// prettier-ignore
//                                      T  A  E  M  S  L  G
const EXPECTED: Record<Permission, readonly [boolean, boolean, boolean, boolean, boolean, boolean, boolean]> = {
  'content.view_published':            [Y, Y, Y, Y, Y, Y, Y],
  'progress.sync':                     [Y, Y, Y, Y, Y, Y, N],
  'question.ask':                      [Y, Y, Y, Y, Y, Y, N],
  'quiz.take':                         [Y, Y, Y, Y, Y, Y, N],
  'poll.vote':                         [Y, Y, Y, Y, Y, Y, N],
  'bookmark.manage':                   [Y, Y, Y, Y, Y, Y, N],
  'notify.subscribe':                  [Y, Y, Y, Y, Y, Y, N],
  'content.edit':                      [Y, Y, Y, N, N, N, N],
  'import.manage':                     [Y, Y, Y, N, N, N, N],
  'content.publish':                   [Y, N, N, N, N, N, N],
  'ai_draft.approve':                  [Y, N, N, N, N, N, N],
  'announcement.publish':              [Y, N, Y, N, Y, N, N],
  'question.answer':                   [Y, N, N, N, N, N, N],
  'question.moderate':                 [Y, N, N, Y, N, N, N],
  'quiz.create':                       [Y, N, Y, N, Y, N, N],
  'quiz.publish':                      [Y, N, N, N, N, N, N],
  'poll.create':                       [Y, N, Y, N, Y, N, N],
  'poll.publish':                      [Y, N, Y, N, N, N, N],
  'analytics.view':                    [Y, Y, Y, N, Y, N, N],
  'notify.broadcast':                  [Y, N, N, N, N, N, N],
  'content.trash':                     [Y, N, N, N, N, N, N],
  'content.trash_own_draft':           [Y, N, Y, N, N, N, N],
  'site.configure':                    [Y, Y, N, N, N, N, N],
  'team.manage':                       [Y, Y, N, N, N, N, N],
  'settings.manage':                   [Y, Y, N, N, N, N, N],
  'archive.export':                    [Y, N, N, N, N, N, N],
  'audit.read':                        [Y, Y, N, N, N, N, N],
  'question.view_author':              [N, N, N, N, N, N, N],
};

const ROLE_ORDER: readonly Role[] = [
  'teacher',
  'admin',
  'editor',
  'moderator',
  'assistant',
  'listener',
  'guest',
];

describe('матрица прав', () => {
  it('эталон описывает все права и все роли', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...PERMISSIONS].sort());
    expect([...ROLE_ORDER].sort()).toEqual([...ROLES].sort());
  });

  const cells = PERMISSIONS.flatMap((permission) =>
    ROLE_ORDER.map((role, i) => [permission, role, EXPECTED[permission][i]] as const),
  );

  it.each(cells)('%s для %s = %s', (permission, role, expected) => {
    expect(can(role, permission)).toBe(expected);
  });

  it('автора вопроса не видит никто, включая преподавателя и администратора', () => {
    for (const role of ROLES) expect(can(role, 'question.view_author')).toBe(false);
  });

  it('администратор не публикует религиозный контент и не подтверждает ИИ', () => {
    expect(can('admin', 'content.publish')).toBe(false);
    expect(can('admin', 'ai_draft.approve')).toBe(false);
    expect(can('admin', 'question.answer')).toBe(false);
  });

  it('неизвестная роль или право — отказ', () => {
    expect(can('root' as Role, 'content.edit')).toBe(false);
    expect(can('teacher', 'everything' as Permission)).toBe(false);
  });
});

describe('двухфакторная защита', () => {
  it('обязательна для всей команды и не нужна слушателю и гостю', () => {
    expect([...STAFF_ROLES].sort()).toEqual([
      'admin',
      'assistant',
      'editor',
      'moderator',
      'teacher',
    ]);
    for (const role of STAFF_ROLES) expect(requiresMfa(role)).toBe(true);
    expect(requiresMfa('listener')).toBe(false);
    expect(requiresMfa('guest')).toBe(false);
  });
});
