import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { mailProblem } from './mail-problem';
import { createSmtpMailer } from './mailer';

const message = { to: 'a@example.ru', subject: 's', text: 't' };

/** Ошибка отправки через почтовый сервер, который отвечает заготовленными строками. */
async function failure(reply: (line: string) => string): Promise<unknown> {
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.write('220 test\r\n');
    socket.on('data', (data) => {
      for (const line of data.toString().split('\r\n').filter(Boolean)) {
        socket.write(`${reply(line)}\r\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mailer = createSmtpMailer({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    secure: false,
    user: 'lecturer@example.ru',
    password: 'wrong',
    from: 'lecturer@example.ru',
  });
  try {
    await mailer.send(message);
    return null;
  } catch (error) {
    return error;
  } finally {
    server.close();
  }
}

describe('почему не ушло пробное письмо', () => {
  const hello = '250-test\r\n250 AUTH PLAIN';

  it('неверный пароль', async () => {
    const error = await failure((line) =>
      line.startsWith('EHLO') ? hello : '535 5.7.8 authentication failed',
    );
    expect(mailProblem(error)).toBe('auth');
  });
  it('сервер отказался от отправителя', async () => {
    const error = await failure((line) => {
      if (line.startsWith('EHLO')) return hello;
      return line.startsWith('AUTH') ? '235 ok' : '553 5.7.1 sender rejected';
    });
    expect(mailProblem(error)).toBe('rejected');
  });
  it('порт закрыт', async () => {
    const mailer = createSmtpMailer({
      host: '127.0.0.1',
      port: 1,
      secure: false,
      from: 'a@example.ru',
    });
    const error = await mailer.send(message).catch((e: unknown) => e);
    expect(mailProblem(error)).toBe('connect');
  });
  it('что угодно ещё', () => {
    expect(mailProblem(new Error('?'))).toBe('other');
    expect(mailProblem(null)).toBe('other');
  });
});
