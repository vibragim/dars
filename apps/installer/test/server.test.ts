import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { errorCode, ERRORS } from '../src/core/errors';
import { mailInput, mailServer } from '../src/core/mail';
import {
  encodeInput,
  normalizeHost,
  parseAnswer,
  publicIp,
  Server,
  temporaryHost,
  updateState,
  type Status,
} from '../src/core/server';
import { fakeServer, PASSWORD } from './fake-server';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

/** Вместо deploy/site.sh — короткий сценарий: только ответы, на компьютере ничего не меняет. */
async function connect(script: string) {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  writeFileSync(join(dir, 'site.sh'), script);
  writeFileSync(join(dir, 'site.tar.gz'), 'архив');
  const fake = await fakeServer();
  cleanup.push(fake.close);
  const server = await Server.connect(
    { host: '127.0.0.1', port: fake.port, user: 'root', password: PASSWORD },
    {
      script: join(dir, 'site.sh'),
      archive: join(dir, 'site.tar.gz'),
      version: '2',
      profile: 'start',
    },
    { ip: '127.0.0.1' },
  );
  cleanup.push(() => server.close());
  return { fake, server };
}

describe('разговор с сервером', () => {
  it('ответ проверки', async () => {
    const { server } = await connect(
      'echo "мусор"; echo "OS=ubuntu 24.04"; echo RAM=1960; echo DISK=30000; echo STATE=none; echo "PROBLEMS=ram port80"',
    );
    expect(server.check).toEqual({
      os: 'ubuntu 24.04',
      ramMb: 1960,
      diskMb: 30000,
      state: 'none',
      problems: ['ram', 'port80'],
      used: false,
    });
  });

  it('сценарий не ответил — ошибка, а не пустой сервер', async () => {
    await expect(connect('exit 0')).rejects.toMatchObject({ code: 'other' });
  });

  it('ответы и настройки переживают кавычки, «=» и переводы строк', () => {
    expect(parseAnswer('A=1=2\nплохо\nB_2=\r\n')).toEqual({ A: '1=2', B_2: '' });
    const encoded = encodeInput({ SMTP_PASSWORD: `a'b="c\nд` });
    expect(encoded).not.toContain("a'b");
    const [key, ...rest] = encoded.trim().split('=');
    expect(key).toBe('SMTP_PASSWORD');
    expect(Buffer.from(rest.join('='), 'base64').toString()).toBe(`a'b="c\nд`);
  });
});

describe('ожидание задачи', () => {
  const status = (result: string, error = ''): Status => ({
    state: 'live',
    job: 'update',
    result: result as Status['result'],
    step: 'build',
    error,
    host: '',
    profile: '',
    mail: '',
    hasPrevious: false,
    version: '',
    healthy: true,
  });
  async function waiting(answers: (Status | 'drop')[]) {
    const { fake, server } = await connect('echo STATE=live');
    let i = 0;
    const ask = server.status.bind(server);
    server.status = async () => {
      const answer = answers[Math.min(i++, answers.length - 1)]!;
      if (answer !== 'drop') return answer;
      fake.drop();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return ask();
    };
    const seen: string[] = [];
    const end = server.wait((s) => seen.push(s.result), { every: 5, reconnects: 3 });
    return { end, seen, fake };
  }

  it('связь оборвалась — входим снова и ждём дальше', async () => {
    const { end, seen, fake } = await waiting([status('running'), 'drop', status('ok')]);
    expect((await end).result).toBe('ok');
    expect(seen).toEqual(['running', 'ok']);
    expect(fake.seen.clients).toBe(2);
  });

  it('неудача и прерванная задача — понятные ошибки', async () => {
    await expect((await waiting([status('fail', 'build')])).end).rejects.toMatchObject({
      code: 'build',
    });
    await expect((await waiting([status('interrupted')])).end).rejects.toMatchObject({
      code: 'interrupted',
    });
  });

  it('неудача с кодом «связь» не похожа на обрыв: снова не входим', async () => {
    const { end, fake } = await waiting([status('fail', 'connection')]);
    await expect(end).rejects.toMatchObject({ code: 'connection' });
    expect(fake.seen.clients).toBe(1);
  });
});

describe('адреса', () => {
  it('временный адрес', () => {
    expect(temporaryHost('203.0.113.10')).toBe('203-0-113-10.sslip.io');
  });
  it('домен — в любом виде, как его копируют', () => {
    expect(normalizeHost(' https://Moi-Uroki.ru/start ')).toBe('moi-uroki.ru');
    expect(normalizeHost('уроки.рф')).toBe('xn--h1adlho.xn--p1ai');
    for (const bad of ['', 'уроки', '203.0.113.10', 'a b.ru', 'http://']) {
      expect(() => normalizeHost(bad)).toThrow(ERRORS.bad_HOST);
    }
  });
  it('внутренний адрес и IPv6 — понятный отказ', async () => {
    await expect(publicIp('192.168.0.5')).rejects.toMatchObject({ code: 'private' });
    await expect(publicIp('2001:db8::1')).rejects.toMatchObject({ code: 'address_v6' });
    expect(await publicIp('203.0.113.10')).toBe('203.0.113.10');
  });
});

describe('почта', () => {
  it('службу узнаём по адресу', () => {
    expect(mailServer('Moi@Yandex.ru')).toBe('smtp.yandex.ru');
    expect(mailServer('moi@bk.ru')).toBe('smtp.mail.ru');
    expect(mailServer('moi@uroki.ru')).toBeNull();
    expect(mailServer('моя почта')).toBeNull();
  });
  it('пробелы из пароля приложения убираем, пробное письмо по умолчанию — себе', () => {
    expect(
      mailInput({ email: ' moi@ya.ru ', password: 'abcd efgh ', server: '', to: '' }),
    ).toMatchObject({
      SMTP_HOST: 'smtp.yandex.ru',
      SMTP_USER: 'moi@ya.ru',
      SMTP_PASSWORD: 'abcdefgh',
      MAIL_TO: 'moi@ya.ru',
    });
  });
});

describe('обновление', () => {
  const bundle = { profile: 'start', version: '202612251000-b' };
  it('только новее и только свой сайт', () => {
    const at = (version: string, profile = 'start') => updateState({ version, profile }, bundle);
    expect(at('202612240900-a')).toBe('available');
    expect(at('')).toBe('available');
    expect(at('202612251000-b')).toBe('latest');
    expect(at('202612260000-c')).toBe('latest');
    expect(at('202612240900-a', 'other')).toBe('other_profile');
  });
});

it('у каждой причины отказа из deploy/site.sh есть объяснение', async () => {
  const { readFile } = await import('node:fs/promises');
  const script = await readFile(new URL('../../../deploy/site.sh', import.meta.url), 'utf8');
  const codes = [
    ...[...script.matchAll(/\bfail ([a-z_0-9]+)/g)].map((m) => m[1]!),
    ...[...script.matchAll(/say ERROR ([a-z_]+)/g)].map((m) => m[1]!),
    ...[...script.matchAll(/found="\$found ([a-z]+)"/g)].map((m) => m[1]!),
    ...[...script.matchAll(/^ *valid ([A-Z_]+)/gm)].map((m) => `bad_${m[1]!}`),
  ];
  // эти коды — ошибка программы, а не человека: для них общее объяснение
  const internal = [
    'job',
    'root',
    'mail_',
    'bad_IP',
    'bad_PROFILE',
    'bad_SMTP_PORT',
    'bad_SMTP_SECURE',
  ];
  expect(codes.length).toBeGreaterThan(20);
  const missing = codes.filter((code) => !internal.includes(code) && errorCode(code) === 'other');
  expect(missing.filter((code) => code !== 'other')).toEqual([]);
});
