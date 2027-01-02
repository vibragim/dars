import { describe, expect, it } from 'vitest';
import { decrypt, deriveKey, encrypt, hmac, randomToken, safeEqual, sha256 } from './crypto';

describe('crypto', () => {
  it('randomToken — 32 байта в base64url (43 символа), каждый раз новый', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });
  it('sha256 и hmac детерминированы, hmac зависит от ключа', () => {
    expect(sha256('x')).toBe(sha256('x'));
    expect(hmac('k1', 'x')).not.toBe(hmac('k2', 'x'));
  });
  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
  it('AES-GCM: шифрует, расшифровывает и обнаруживает подмену', () => {
    const key = deriveKey('s'.repeat(32), 'totp');
    const box = encrypt(key, 'JBSWY3DPEHPK3PXP');
    expect(box).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decrypt(key, box)).toBe('JBSWY3DPEHPK3PXP');
    const tampered = box.slice(0, -2) + (box.endsWith('A') ? 'BB' : 'AA');
    expect(() => decrypt(key, tampered)).toThrow();
    expect(() => decrypt(deriveKey('s'.repeat(32), 'other'), box)).toThrow();
  });
  it('AES-GCM: укороченная метка не принимается, даже если это начало верной', () => {
    const key = deriveKey('s'.repeat(32), 'totp');
    const [version, iv, tag, data] = encrypt(key, 'JBSWY3DPEHPK3PXP').split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => decrypt(key, [version, iv, short, data].join('.'))).toThrow();
  });
});
