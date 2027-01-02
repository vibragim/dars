import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createRejections, createSmtpMailer, isAddressRejected } from './mailer';

let server: Server | undefined;
afterEach(() => void server?.close());

/** Почтовый сервер, который на адрес получателя отвечает строкой reply. */
async function refusal(reply: string): Promise<unknown> {
  server = createServer((socket) => {
    socket.write('220 test\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        if (/^RCPT/i.test(line)) socket.write(`${reply}\r\n`);
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  const mailer = createSmtpMailer({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    secure: false,
    from: 'site@example.test',
  });
  return mailer.send({ to: 'reader@example.test', subject: 'x', text: 'x' }).then(
    () => null,
    (error: unknown) => error,
  );
}

describe('отказ почтового сервера', () => {
  it.each([
    ['550 5.1.1 No such user', true],
    ['553 5.1.2 Bad recipient address', true],
    ['550 5.7.1 No such user!', true],
    [
      '550 Message was not accepted -- invalid mailbox. Local mailbox x@ex.test is unavailable: user not found',
      true,
    ],
    [
      '550 5.1.1 <author@ex.test>: Recipient address rejected: User unknown in virtual mailbox table',
      true,
    ],
    ['550 5.1.2 <no.spam@ex.test>: Recipient address rejected: Domain not found', true],
    ['550 no.spam@ex.test: mailbox unavailable', true],
    ['552 5.2.2 Mailbox full, over quota', true],
    ['501 5.1.3 Bad recipient address syntax', true],
    ['550 5.4.1 Recipient address rejected: Access denied', true],
    ['550 5.7.1 Policy rejection on the target address', true],
    ['550 spam message rejected. Mailbox x@ex.test is frozen', true],
    ['554 5.7.1 Mailbox full', true],
    // не приняли команду или соединение: адрес ни при чём
    ['530 5.7.0 Must issue a STARTTLS command first', false],
    ['530 Must issue a STARTTLS command first', false],
    ['521 5.3.2 System not accepting network messages', false],
    ['501 Syntax error in parameters', false],
    ['550 IP 192.0.2.1 is not allowed to send mail', false],
    ['550 HELO required', false],
    // временный отказ — повторить
    ['450 4.2.1 Mailbox busy', false],
    // сервер не пускает нас самих — это сбой почты, а не адреса
    ['550 5.7.1 Relaying denied', false],
    ['554 Blocked by policy', false],
    ['550 5.1.0 <site@ex.test>: Sender address rejected: User unknown', false],
    ['550 Sender verify failed', false],
    ['554 5.7.1 <x@ex.test>: Relay access denied', false],
    ['550 5.1.0 <x@ex.test>: Recipient address rejected: Access denied', false],
    ['550 5.4.5 Daily user sending quota exceeded', false],
    ['521 5.2.1 Too many emails sent today, limit exceeded', false],
    ['503 5.5.1 Error: need MAIL command', false],
  ])('«%s» — ящика нет: %s', async (reply, rejected) => {
    const error = await refusal(reply);
    expect(error).toBeInstanceOf(Error);
    expect(isAddressRejected(error)).toBe(rejected);
  });

  it('несколько отказов подряд без единого принятого письма — уже сбой', () => {
    const no = { command: 'RCPT TO', responseCode: 550, response: '550 5.1.1 No such user' };
    const r = createRejections();
    expect([1, 2, 3, 4].map(() => r.final(no))).toEqual([true, true, true, false]);
    r.accepted();
    expect(r.final(no)).toBe(true);
    expect(r.final(new Error('timeout'))).toBe(false);
  });
});
