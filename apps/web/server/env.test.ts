import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv as parseDotenv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';
import { generateAuthorKeys } from './question-crypto';
import { generatePushKeys } from './web-push';

const example = parseDotenv(
  readFileSync(fileURLToPath(new URL('../../../.env.example', import.meta.url)), 'utf8'),
) as Record<string, string>;
const production = {
  ...example,
  NODE_ENV: 'production',
  APP_URL: 'https://lectures.example',
  SMARTCAPTCHA_SERVER_KEY: 's',
  SMARTCAPTCHA_CLIENT_KEY: 'c',
};

describe('переменные окружения', () => {
  it('.env.example подходит для локальной разработки', () => {
    expect(parseEnv(example).APP_URL).toBe('http://localhost:3000');
  });
  it('ключ из .env.example в проде не принимается', () => {
    expect(() => parseEnv(production)).toThrow(/AUTH_SECRET/);
  });
  it('и на настоящем домене, даже если забыли NODE_ENV=production', () => {
    expect(() => parseEnv({ ...production, NODE_ENV: 'development' })).toThrow(/AUTH_SECRET/);
  });
  it('ошибка в адресе называет APP_URL', () => {
    expect(() => parseEnv({ ...example, APP_URL: 'lectures.example' })).toThrow(/APP_URL/);
  });
  it('со своим ключом прод запускается', () => {
    expect(parseEnv({ ...production, AUTH_SECRET: 'k'.repeat(64) }).NODE_ENV).toBe('production');
  });
  it('без ключей капчи прод не запускается', () => {
    const noKeys = {
      ...production,
      SMARTCAPTCHA_SERVER_KEY: '',
      SMARTCAPTCHA_CLIENT_KEY: '',
      AUTH_SECRET: 'k'.repeat(64),
    };
    expect(() => parseEnv(noKeys)).toThrow(/SMARTCAPTCHA_SERVER_KEY/);
    expect(() => parseEnv({ ...noKeys, CAPTCHA_DISABLED: 'false' })).toThrow(/SMARTCAPTCHA/);
  });
  it('ключ вопросов — открытый (qpk1_…); закрытый ключ сайту в проде не дают', () => {
    const ok = { ...production, AUTH_SECRET: 'k'.repeat(64) };
    const keys = generateAuthorKeys();
    expect(
      parseEnv({ ...ok, QUESTION_AUTHOR_PUBLIC_KEY: keys.publicKey }).QUESTION_AUTHOR_PUBLIC_KEY,
    ).toBe(keys.publicKey);
    for (const wrong of ['short', keys.publicKey.slice(5), keys.privateKey]) {
      expect(() => parseEnv({ ...ok, QUESTION_AUTHOR_PUBLIC_KEY: wrong })).toThrow(
        /QUESTION_AUTHOR_PUBLIC_KEY/,
      );
    }
    // не каноничный вид ключа (старший бит) — тоже отказ при запуске, а не сбой писем потом
    const raw = Buffer.from(keys.publicKey.slice(5), 'base64url');
    raw[31] = raw[31]! | 0x80;
    expect(() =>
      parseEnv({ ...ok, QUESTION_AUTHOR_PUBLIC_KEY: `qpk1_${raw.toString('base64url')}` }),
    ).toThrow(/QUESTION_AUTHOR_PUBLIC_KEY/);
    expect(() => parseEnv({ ...ok, QUESTION_AUTHOR_PRIVATE_KEY: keys.privateKey })).toThrow(
      /QUESTION_AUTHOR_PRIVATE_KEY/,
    );
    // в разработке один .env на сайт и обработчик — это допустимо
    expect(parseEnv({ ...example, QUESTION_AUTHOR_PRIVATE_KEY: keys.privateKey }).NODE_ENV).toBe(
      'development',
    );
  });
  it('ключ push — открытый ключ VAPID; закрытый сайту в проде не дают', () => {
    const ok = { ...production, AUTH_SECRET: 'k'.repeat(64) };
    const keys = generatePushKeys();
    expect(parseEnv({ ...ok, PUSH_VAPID_PUBLIC_KEY: keys.publicKey }).PUSH_VAPID_PUBLIC_KEY).toBe(
      keys.publicKey,
    );
    expect(parseEnv(ok).PUSH_VAPID_PUBLIC_KEY).toBeUndefined();
    for (const wrong of [keys.privateKey, keys.publicKey.slice(1), `${keys.publicKey}=`]) {
      expect(() => parseEnv({ ...ok, PUSH_VAPID_PUBLIC_KEY: wrong })).toThrow(
        /PUSH_VAPID_PUBLIC_KEY/,
      );
    }
    expect(() => parseEnv({ ...ok, PUSH_VAPID_PRIVATE_KEY: keys.privateKey })).toThrow(
      /PUSH_VAPID_PRIVATE_KEY/,
    );
    // в разработке один .env на сайт и обработчик — это допустимо
    expect(parseEnv({ ...example, PUSH_VAPID_PRIVATE_KEY: keys.privateKey }).NODE_ENV).toBe(
      'development',
    );
  });
  it('встроенной капче ключи не нужны', () => {
    const own = {
      ...production,
      SMARTCAPTCHA_SERVER_KEY: '',
      SMARTCAPTCHA_CLIENT_KEY: '',
      AUTH_SECRET: 'k'.repeat(64),
    };
    expect(parseEnv({ ...own, CAPTCHA_BUILTIN: 'true' }).CAPTCHA_BUILTIN).toBe(true);
    expect(() => parseEnv({ ...own, CAPTCHA_BUILTIN: 'false' })).toThrow(/SMARTCAPTCHA/);
  });
  it('капчу отключает только явный CAPTCHA_DISABLED=true (закрытый паролем показ)', () => {
    const demo = {
      ...production,
      SMARTCAPTCHA_SERVER_KEY: '',
      SMARTCAPTCHA_CLIENT_KEY: '',
      CAPTCHA_DISABLED: 'true',
    };
    expect(parseEnv({ ...demo, AUTH_SECRET: 'k'.repeat(64) }).CAPTCHA_DISABLED).toBe(true);
    // остальные требования прода остаются
    expect(() => parseEnv(demo)).toThrow(/AUTH_SECRET/);
    expect(() =>
      parseEnv({ ...demo, AUTH_SECRET: 'k'.repeat(64), APP_URL: 'http://lectures.example' }),
    ).toThrow(/APP_URL/);
  });
});
