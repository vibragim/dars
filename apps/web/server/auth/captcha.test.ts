import { describe, expect, it } from 'vitest';
import { solveChallenge } from '@/lib/captcha-work';
import { captchaKind, createBuiltinCaptcha } from './captcha';

const SECRET = 'k'.repeat(64);
const START = Date.parse('2026-12-25T10:00:00Z');
const BITS = 8;

function setup(secret = SECRET) {
  const clock = { now: START };
  return { clock, captcha: createBuiltinCaptcha(secret, { bits: BITS, now: () => clock.now }) };
}
const solve = async (c: { challenge: string; bits: number }) =>
  (await solveChallenge(c.challenge, c.bits))!;

describe('встроенная капча', () => {
  it('решённое задание проходит, и только один раз', async () => {
    const { captcha } = setup();
    const answer = await solve(captcha.issue());
    expect(await captcha.verify(answer, '1.1.1.1')).toBe(true);
    expect(await captcha.verify(answer, '1.1.1.1')).toBe(false);
  });

  it('два одновременных запроса с одним ответом — проходит один', async () => {
    const { captcha } = setup();
    const answer = await solve(captcha.issue());
    const results = await Promise.all([captcha.verify(answer, 'a'), captcha.verify(answer, 'b')]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('без ответа, с мусором и с нерешённым заданием — отказ', async () => {
    const { captcha } = setup();
    const { challenge } = captcha.issue();
    for (const token of [undefined, '', '.', '....', 'a.b.c.d', challenge, `${challenge}.`]) {
      expect(await captcha.verify(token, '1.1.1.1')).toBe(false);
    }
    // ищем число, которое точно не подходит
    const { leadingZeroBits } = await import('@/lib/captcha-work');
    const { createHash } = await import('node:crypto');
    let n = 0;
    while (leadingZeroBits(createHash('sha256').update(`${challenge}.${n}`).digest()) >= BITS)
      n += 1;
    expect(await captcha.verify(`${challenge}.${n}`, '1.1.1.1')).toBe(false);
  });

  it('другой вид того же ответа не даёт второй попытки', async () => {
    const { captcha } = setup();
    const { challenge } = captcha.issue();
    // у одного задания много решений: второе решение того же задания уже не принимаем
    const { leadingZeroBits } = await import('@/lib/captcha-work');
    const { createHash } = await import('node:crypto');
    const answers: string[] = [];
    for (let n = 0; answers.length < 2; n += 1) {
      const answer = `${challenge}.${n}`;
      if (leadingZeroBits(createHash('sha256').update(answer).digest()) >= BITS) {
        answers.push(answer);
      }
    }
    expect(await captcha.verify(answers[0], 'a')).toBe(true);
    expect(await captcha.verify(answers[1], 'a')).toBe(false);
  });

  it('просроченное задание не принимается', async () => {
    const { captcha, clock } = setup();
    const answer = await solve(captcha.issue());
    clock.now += 10 * 60_000 + 1;
    expect(await captcha.verify(answer, '1.1.1.1')).toBe(false);
  });

  it('срок и подпись подделать нельзя', async () => {
    const { captcha } = setup();
    const other = setup('z'.repeat(64)).captcha;
    expect(await captcha.verify(await solve(other.issue()), '1.1.1.1')).toBe(false);
    const { challenge } = captcha.issue();
    const [nonce, expires, sign] = challenge.split('.');
    const later = `${nonce}.${(parseInt(expires!, 36) + 1).toString(36)}.${sign}`;
    expect(await captcha.verify(await solve({ challenge: later, bits: BITS }), '1')).toBe(false);
  });
});

describe('какая капча работает', () => {
  const off = { CAPTCHA_BUILTIN: false, CAPTCHA_DISABLED: false };
  it('ключи Яндекса важнее встроенной, встроенная важнее «отключено»', () => {
    const keys = { SMARTCAPTCHA_SERVER_KEY: 's', SMARTCAPTCHA_CLIENT_KEY: 'c' };
    expect(captchaKind({ ...off, ...keys, CAPTCHA_BUILTIN: true })).toBe('yandex');
    expect(captchaKind({ CAPTCHA_BUILTIN: true, CAPTCHA_DISABLED: true })).toBe('builtin');
    expect(captchaKind({ ...off, CAPTCHA_DISABLED: true })).toBe('none');
    expect(captchaKind(off)).toBe('none');
  });
});
