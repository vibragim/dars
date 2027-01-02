import { describe, expect, it } from 'vitest';
import { checkNewPassword, hashPassword, verifyPassword } from './password';

describe('checkNewPassword', () => {
  it('требует минимум 10 символов', () => {
    expect(checkNewPassword('Abc123!xy')).toBe('too_short');
    expect(checkNewPassword('ТолькоДесять')).toBeNull();
  });
  it('считает символы, а не байты (кириллица и эмодзи)', () => {
    expect(checkNewPassword('ж'.repeat(9))).toBe('too_short');
  });
  it('отклоняет пароли из списка утечек независимо от регистра', () => {
    expect(checkNewPassword('1234567890')).toBe('common');
    expect(checkNewPassword('QWERTYUIOP')).toBe('common');
  });
  it('отклоняет пароль, содержащий имя из email', () => {
    expect(checkNewPassword('magomed2026!x', 'magomed@example.ru')).toBe('contains_email');
  });
  it('отклоняет слишком длинный', () => {
    expect(checkNewPassword('a'.repeat(129))).toBe('too_long');
  });
});

describe('Argon2id', () => {
  it('хэширует в формате argon2id и проверяет', async () => {
    const h = await hashPassword('верный-пароль-2026');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'верный-пароль-2026')).toBe(true);
    expect(await verifyPassword(h, 'неверный-пароль')).toBe(false);
  });
  it('битый хэш не роняет проверку', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });
});
