import { ROLES } from '@it/shared';
import { describe, expect, it } from 'vitest';
import { homeAfterLogin } from './after-login';

describe('куда вести после входа', () => {
  it('в кабинет — только тех, у кого он есть; остальных — на Главную', () => {
    expect(Object.fromEntries(ROLES.map((r) => [r, homeAfterLogin(r)]))).toEqual({
      teacher: '/studio',
      admin: '/studio',
      editor: '/studio',
      // модератору в кабинете доступны только вопросы
      moderator: '/studio/questions',
      // помощник готовит опросы и тесты: сразу в «Добавить»
      assistant: '/studio/add',
      listener: '/',
      guest: '/',
    });
  });
  it.each([undefined, null, 'owner', 1, 'constructor'])('непонятная роль %s — на Главную', (role) =>
    expect(homeAfterLogin(role)).toBe('/'),
  );
});
