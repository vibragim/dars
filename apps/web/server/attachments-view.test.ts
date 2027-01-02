import type { Role } from '@it/shared';
import { describe, expect, it } from 'vitest';
import type { StudioAttachment } from './attachments';
import { editorAttachments } from './attachments-view';

const at = new Date('2026-12-23T10:00:00.000Z');
const file = (over: Partial<StudioAttachment>): StudioAttachment => ({
  id: 'a1',
  title: { ru: 'Конспект', ar: 'ملخص' },
  kind: 'pdf',
  sizeBytes: 2.4 * 1024 ** 2,
  position: 1,
  verified: false,
  updatedAt: at,
  createdBy: 'u-author',
  ...over,
});
const user = (role: Role, userId = 'u-me', mfaSatisfied = true) => ({
  sessionId: 's',
  userId,
  role,
  mfaSatisfied,
  expiresAt: new Date('2027-01-01'),
});
const ru = { locale: 'ru', main: 'ru' } as const;

describe('материалы в редакторе кабинета', () => {
  it('название на языке страницы, размер строкой, версия — время правки', () => {
    const [item] = editorAttachments([file({})], user('teacher'), { locale: 'ar', main: 'ru' });
    expect(item).toMatchObject({ title: 'ملخص', version: '2026-12-23T10:00:00.000Z' });
    expect(item!.size).toMatch(/2.4/);
  });

  it('кто добавил файл, в браузер не уходит', () => {
    const [item] = editorAttachments([file({})], user('teacher'), ru);
    expect(Object.keys(item!).sort()).toEqual(
      [
        'canRemove',
        'canRename',
        'hint',
        'id',
        'kind',
        'size',
        'title',
        'verified',
        'version',
      ].sort(),
    );
    expect(JSON.stringify(item)).not.toContain('u-author');
  });

  it.each([
    // роль, свой ли файл, подтверждён ли → переименовать, удалить, подсказка
    ['teacher', false, true, true, true, null],
    ['editor', true, false, true, true, null],
    ['editor', false, false, true, false, 'removeNotYours'],
    ['editor', true, true, false, false, 'teacherOnly'],
    ['admin', true, false, true, false, 'removeTeacherOnly'],
    ['admin', false, true, false, false, 'teacherOnly'],
  ] as const)(
    '%s, свой: %s, подтверждён: %s → %s, %s, %s',
    (role, mine, verified, rename, remove, hint) => {
      const [item] = editorAttachments(
        [file({ verified, createdBy: mine ? 'u-me' : 'u-author' })],
        user(role),
        ru,
      );
      expect([item!.canRename, item!.canRemove, item!.hint]).toEqual([rename, remove, hint]);
    },
  );
});
