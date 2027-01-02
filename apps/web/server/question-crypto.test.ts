import { describe, expect, it } from 'vitest';
import { hmac } from './crypto';
import {
  authorLookup,
  authorPrivateKey,
  authorPublicKey,
  authorPublicKeyOf,
  generateAuthorKeys,
  openAuthor,
  sealAuthor,
} from './question-crypto';

const USER = '0190f3a2-7c1d-7b8e-9a4f-2d6c8e1b5a30';
const QUESTION = '4b3f1c9e-2a7d-4e8b-b1c6-9d0e5f7a3b21';

describe('связь «вопрос → автор» (ADR 0018)', () => {
  it('сайт запечатывает открытым ключом, обработчик открывает закрытым', () => {
    const keys = generateAuthorKeys();
    const sealed = sealAuthor(authorPublicKey(keys.publicKey), USER, QUESTION);
    expect(sealed).toMatch(
      /^q1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/,
    );
    expect(sealed).not.toContain(USER);
    expect(openAuthor(authorPrivateKey(keys.privateKey), sealed, QUESTION)).toBe(USER);
  });

  it('каждый конверт новый: по шифртексту не видно, что автор тот же', () => {
    const publicKey = authorPublicKey(generateAuthorKeys().publicKey);
    const a = sealAuthor(publicKey, USER, QUESTION);
    const b = sealAuthor(publicKey, USER, QUESTION);
    expect(a).not.toBe(b);
    expect(a.split('.')[1]).not.toBe(b.split('.')[1]);
  });

  it('чужой закрытый ключ не открывает конверт', () => {
    const sealed = sealAuthor(authorPublicKey(generateAuthorKeys().publicKey), USER, QUESTION);
    const stranger = authorPrivateKey(generateAuthorKeys().privateKey);
    expect(() => openAuthor(stranger, sealed, QUESTION)).toThrow();
  });

  it('конверт привязан к вопросу: переставленный к другому вопросу не открывается', () => {
    const keys = generateAuthorKeys();
    const sealed = sealAuthor(authorPublicKey(keys.publicKey), USER, QUESTION);
    const other = '9c2e7a41-5d3b-4f6a-8e1c-0b7d2f4a6c58';
    expect(() => openAuthor(authorPrivateKey(keys.privateKey), sealed, other)).toThrow();
  });

  it('подмена любой части конверта обнаруживается', () => {
    const keys = generateAuthorKeys();
    const privateKey = authorPrivateKey(keys.privateKey);
    const sealed = sealAuthor(authorPublicKey(keys.publicKey), USER, QUESTION);
    const parts = sealed.split('.');
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i] ?? '';
      const flipped = (part[0] === 'A' ? 'B' : 'A') + part.slice(1);
      const tampered = parts.map((p, j) => (j === i ? flipped : p)).join('.');
      expect(() => openAuthor(privateKey, tampered, QUESTION)).toThrow();
    }
    expect(() => openAuthor(privateKey, sealed.replace(/^q1/, 'q2'), QUESTION)).toThrow();
    expect(() => openAuthor(privateKey, parts.slice(0, 4).join('.'), QUESTION)).toThrow();
  });

  it('укороченная метка и другая длина iv не принимаются', () => {
    const keys = generateAuthorKeys();
    const privateKey = authorPrivateKey(keys.privateKey);
    const [version, eph, iv, tag, data] = sealAuthor(
      authorPublicKey(keys.publicKey),
      USER,
      QUESTION,
    ).split('.');
    const cut = (value: string, size: number) =>
      Buffer.from(value, 'base64url').subarray(0, size).toString('base64url');
    const shortTag = [version, eph, iv, cut(tag!, 4), data].join('.');
    expect(() => openAuthor(privateKey, shortTag, QUESTION)).toThrow(/16 байта/);
    const shortIv = [version, eph, cut(iv!, 8), tag, data].join('.');
    expect(() => openAuthor(privateKey, shortIv, QUESTION)).toThrow(/12 байта/);
  });

  it('закрытый ключ сам знает свой открытый: пара из генератора согласована', () => {
    const keys = generateAuthorKeys();
    expect(authorPublicKeyOf(authorPrivateKey(keys.privateKey))).toBe(keys.publicKey);
    expect(keys.publicKey).toMatch(/^qpk1_[A-Za-z0-9_-]{43}$/);
    expect(keys.privateKey).toMatch(/^qsk1_[A-Za-z0-9_-]{43}$/);
    expect(keys.privateKey.slice(5)).not.toBe(keys.publicKey.slice(5));
  });

  it('ключи неверного вида отклоняются с понятной ошибкой', () => {
    expect(() => authorPublicKey('qpk1_short')).toThrow(/32 байта/);
    expect(() => authorPrivateKey('qsk1_')).toThrow(/32 байта/);
    // 33 байта и «не каноничный» base64url
    expect(() => authorPublicKey(`qpk1_${Buffer.alloc(33, 1).toString('base64url')}`)).toThrow(
      /32 байта/,
    );
    expect(() => authorPublicKey(`${generateAuthorKeys().publicKey}=`)).toThrow(/32 байта/);
    // старший бит: тот же ключ X25519 в другом виде дал бы другую соль
    const raw = Buffer.from(generateAuthorKeys().publicKey.slice(5), 'base64url');
    raw[31] = raw[31]! | 0x80;
    expect(() => authorPublicKey(`qpk1_${raw.toString('base64url')}`)).toThrow(/каноничном/);
  });

  it('открытый и закрытый ключ не перепутать: у каждого своя приставка', () => {
    const keys = generateAuthorKeys();
    expect(() => authorPublicKey(keys.privateKey)).toThrow(/другого вида \(qsk1_/);
    expect(() => authorPrivateKey(keys.publicKey)).toThrow(/другого вида \(qpk1_/);
    // ключ без приставки (старый вид) тоже не принимается
    expect(() => authorPublicKey(keys.publicKey.slice(5))).toThrow(/qpk1_/);
  });
});

describe('метка «Мои вопросы»', () => {
  const secret = 's'.repeat(48);

  it('одна и та же для пользователя, разная для разных пользователей и ключей', () => {
    expect(authorLookup(secret, USER)).toBe(authorLookup(secret, USER));
    expect(authorLookup(secret, USER)).not.toBe(authorLookup(secret, QUESTION));
    expect(authorLookup('t'.repeat(48), USER)).not.toBe(authorLookup(secret, USER));
  });

  it('не совпадает с другими HMAC на AUTH_SECRET: ключ выведен с отдельной меткой', () => {
    expect(authorLookup(secret, USER)).not.toBe(hmac(secret, USER));
    expect(authorLookup(secret, USER)).not.toContain(USER);
  });
});
