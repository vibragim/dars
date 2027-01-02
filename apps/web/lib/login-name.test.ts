import { describe, expect, it } from 'vitest';
import { loginEmail } from './login-name';

describe('короткий логин на сайте показа', () => {
  it('к имени без @ добавляет домен показа', () => {
    expect(loginEmail(' admin ', 'demo')).toBe('admin@demo');
  });
  it('полный адрес не меняет', () => {
    expect(loginEmail('admin@demo', 'demo')).toBe('admin@demo');
    expect(loginEmail('a@example.ru', 'demo')).toBe('a@example.ru');
  });
  it('без домена показа ничего не меняет', () => {
    expect(loginEmail('admin', null)).toBe('admin');
  });
  it('пустую строку не превращает в адрес', () => {
    expect(loginEmail('  ', 'demo')).toBe('');
  });
});
