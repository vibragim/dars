import { describe, expect, it } from 'vitest';
import { effectiveRole, isAllowed } from './authorize';

describe('effectiveRole', () => {
  it('без сессии — гость', () => {
    expect(effectiveRole(null)).toBe('guest');
    expect(isAllowed(null, 'progress.sync')).toBe(false);
  });
  it('преподаватель без TOTP ничего не публикует, но может слушать как слушатель', () => {
    const teacher = { role: 'teacher' as const, mfaSatisfied: false };
    expect(effectiveRole(teacher)).toBe('listener');
    expect(isAllowed(teacher, 'content.publish')).toBe(false);
    expect(isAllowed(teacher, 'progress.sync')).toBe(true);
  });
  it('после TOTP — полные права роли', () => {
    expect(isAllowed({ role: 'teacher', mfaSatisfied: true }, 'content.publish')).toBe(true);
    expect(isAllowed({ role: 'admin', mfaSatisfied: true }, 'content.publish')).toBe(false);
  });
  it('слушателю TOTP не нужен', () => {
    expect(effectiveRole({ role: 'listener', mfaSatisfied: true })).toBe('listener');
  });
});
