import { describe, expect, it } from 'vitest';
import { addDeviceTag } from './known-device';
import { openSignup, sealSignup, SIGNUP_TTL_MS } from './signup';

const secret = 's'.repeat(32);
const signup = { ticket: 'T'.repeat(43), email: 'a@example.ru', next: '/l/urok' };

describe('начатая регистрация в cookie', () => {
  const now = new Date('2027-01-01T10:00:00Z');
  it('открывается тем же ключом, почта не видна, подмена и чужой ключ отвергаются', () => {
    const sealed = sealSignup(secret, signup, now);
    expect(openSignup(secret, sealed, now)).toEqual(signup);
    expect(sealed).not.toContain('example');
    expect(openSignup('x'.repeat(32), sealed, now)).toBeNull();
    expect(openSignup(secret, `${sealed.slice(0, -2)}AA`, now)).toBeNull();
    expect(openSignup(secret, undefined, now)).toBeNull();
  });
  it('через сутки не действует', () => {
    const sealed = sealSignup(secret, signup, now);
    expect(openSignup(secret, sealed, new Date(now.getTime() + SIGNUP_TTL_MS))).toBeNull();
  });
});

describe('знакомые устройства', () => {
  const tag = (c: string) => c.repeat(43);
  it('второй вход того же человека — знакомый, другого — новый', () => {
    const first = addDeviceTag(undefined, tag('a'));
    expect(first.known).toBe(false);
    expect(addDeviceTag(first.value, tag('a'))).toEqual({ known: true, value: first.value });
    expect(addDeviceTag(first.value, tag('b')).known).toBe(false);
  });
  it('помнит не больше восьми человек и не принимает мусор', () => {
    let value = 'мусор.<script>';
    for (const c of 'abcdefghij') ({ value } = addDeviceTag(value, tag(c)));
    expect(value.split('.')).toHaveLength(8);
    expect(addDeviceTag(value, tag('j')).known).toBe(true);
    expect(addDeviceTag(value, tag('a')).known).toBe(false);
  });
});
