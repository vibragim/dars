import { describe, expect, it } from 'vitest';
import { loginHref, safeReturn } from './return-to';

describe('возврат после входа', () => {
  it('пускает на страницы своего сайта вместе с местом в уроке', () => {
    expect(safeReturn('/l/urok-1?t=95')).toBe('/l/urok-1?t=95');
    expect(safeReturn('/studio/materials?status=draft&page=3')).toBe(
      '/studio/materials?status=draft&page=3',
    );
    expect(loginHref('/l/urok-1?t=95')).toBe('/auth/login?next=%2Fl%2Furok-1%3Ft%3D95');
    expect(loginHref('/')).toBe('/auth/login');
  });

  it('чужой сайт, вход, API и мусор не принимает', () => {
    for (const bad of [
      'https://evil.example/',
      '//evil.example',
      '/\\evil.example',
      '/\t/evil.example',
      '/a\\..\\b',
      '/.//evil.example/x',
      '/x/..//evil.example',
      '/%2e//evil.example',
      'javascript:alert(1)',
      'l/urok',
      '/auth/login?next=/',
      '/x/../auth/login',
      '/api/auth/logout',
      '/media/audio/x',
      '',
      null,
      undefined,
      ['/me'],
      `/${'a'.repeat(600)}`,
    ]) {
      expect(safeReturn(bad), String(bad)).toBeNull();
    }
    expect(loginHref('//evil.example')).toBe('/auth/login');
  });
});
