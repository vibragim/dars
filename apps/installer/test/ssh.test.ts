import { Readable, Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { Connection, quote } from '../src/core/ssh';
import { fakeServer, PASSWORD, type FakeOptions } from './fake-server';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

async function serve(options?: FakeOptions) {
  const server = await fakeServer(options);
  cleanup.push(server.close);
  const login = { host: '127.0.0.1', port: server.port, user: 'root', password: PASSWORD };
  const open = async (override = {}, known?: string) => {
    const connection = await Connection.open({ ...login, ...override }, known);
    cleanup.push(() => connection.close());
    return connection;
  };
  return { server, open };
}

describe('вход на сервер', () => {
  it('root с паролем', async () => {
    const { open } = await serve();
    const connection = await open();
    expect(await connection.asRoot('echo "привет $((1 + 1))"; echo беда >&2; exit 3')).toEqual({
      code: 3,
      stdout: 'привет 2\n',
      stderr: 'беда\n',
    });
  });

  it('сервер спрашивает пароль вопросом (keyboard-interactive)', async () => {
    const { open } = await serve({ methods: ['keyboard-interactive'] });
    expect((await (await open()).asRoot('echo ok')).stdout).toBe('ok\n');
  });

  it('неверный пароль — одна попытка за нажатие', async () => {
    const { server, open } = await serve({ methods: ['password', 'keyboard-interactive'] });
    await expect(open({ password: 'нет' })).rejects.toMatchObject({ code: 'auth' });
    expect(server.seen.passwords).toEqual(['нет']);
  });

  it('вход только по ключу', async () => {
    const { server, open } = await serve({ methods: ['publickey'] });
    await expect(open()).rejects.toMatchObject({ code: 'key_only' });
    expect(server.seen.passwords).toEqual([]);
  });

  it('порт закрыт', async () => {
    const { server, open } = await serve();
    server.close();
    await expect(open({ port: 1 })).rejects.toMatchObject({ code: 'refused' });
  });

  it('другой сервер по тому же адресу: пароль ему не отправлен', async () => {
    const { open: openFirst } = await serve();
    const known = (await openFirst()).hostKey;
    expect(known).toMatch(/^SHA256:/);
    const { server, open } = await serve();
    await expect(open({}, known)).rejects.toMatchObject({ code: 'host_key' });
    expect(server.seen.passwords).toEqual([]);
  });

  it('хостинг требует сменить пароль', async () => {
    const { open } = await serve({
      reply: { stderr: 'WARNING: Your password has expired.\n', code: 1 },
    });
    await expect(open()).rejects.toMatchObject({ code: 'password_expired' });
  });
});

describe('sudo', () => {
  it('с паролем: пароль получает только sudo, команда — свой ввод', async () => {
    const { server, open } = await serve({ root: false });
    const connection = await open({ user: 'ubuntu' });
    expect((await connection.asRoot('id -u; cat', { input: 'строка\nещё' })).stdout).toBe(
      '0\nстрока\nещё',
    );
    expect(server.seen.commands.join('\n')).not.toContain(PASSWORD);
  });

  it('без пароля: пароль не попадает во ввод команды', async () => {
    const { open } = await serve({ root: false, nopasswd: true });
    const connection = await open({ user: 'ubuntu' });
    expect((await connection.asRoot('cat', { input: 'x' })).stdout).toBe('x');
  });

  it('нельзя — понятная ошибка', async () => {
    const { open } = await serve({ reply: { stdout: '1000\n', code: 1 } });
    await expect(open()).rejects.toMatchObject({ code: 'sudo' });
  });
});

describe('команды', () => {
  it('большие файлы проходят целиком в обе стороны', async () => {
    const { open } = await serve();
    const connection = await open();
    const data = Buffer.alloc(3_000_000, 'абв');
    const parts: Buffer[] = [];
    const output = new Writable({
      write(chunk: Buffer, _encoding, next) {
        parts.push(chunk);
        next();
      },
    });
    const { code } = await connection.asRoot('cat', {
      input: Readable.from([data.subarray(0, 1_000_000), data.subarray(1_000_000)]),
      output,
    });
    expect(code).toBe(0);
    expect(Buffer.concat(parts).equals(data)).toBe(true);
  });

  it('обрыв связи посреди команды — ошибка, а не вечное ожидание', async () => {
    const { server, open } = await serve();
    const connection = await open();
    const running = connection.asRoot('sleep 5');
    setTimeout(server.drop, 100);
    await expect(running).rejects.toMatchObject({ code: 'connection' });
    await expect(connection.asRoot('true')).rejects.toMatchObject({ code: 'connection' });
  });

  it('кавычки в команде', async () => {
    const { open } = await serve();
    const text = `a'b"c$d\`e`;
    expect((await (await open()).asRoot(`printf %s ${quote(text)}`)).stdout).toBe(text);
  });
});
