import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';

export const PASSWORD = "p'a$s w0rd";

/** sudo, как настоящий: с -S берёт из stdin одну строку, остальное достаётся команде. */
const SUDO = `#!/usr/bin/env bash
ask=1
while [[ "$1" == -* ]]; do
  case "$1" in -n) ask=0 ;; -p) shift ;; esac
  shift
done
if [ "$NOPASSWD" != 1 ]; then
  [ "$ask" = 1 ] || exit 1
  IFS= read -r given
  [ "$given" = "$PASSWORD" ] || { echo 'Sorry, try again.' >&2; exit 1; }
fi
FAKE_UID=0 exec "$@"
`;
const ID = `#!/usr/bin/env bash
echo "\${FAKE_UID:-1000}"
`;

export type FakeOptions = {
  methods?: ('password' | 'keyboard-interactive' | 'publickey')[];
  root?: boolean;
  nopasswd?: boolean;
  /** Ответ на любую команду вместо запуска. */
  reply?: { stdout?: string; stderr?: string; code: number };
};

/** Настоящий SSH-сервер в памяти: команды выполняет bash на этом компьютере. */
export async function fakeServer({
  methods = ['password'],
  root = true,
  nopasswd = false,
  reply,
}: FakeOptions = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'fake-ssh-'));
  mkdirSync(join(bin, 'bin'));
  for (const [name, text] of [
    ['sudo', SUDO],
    ['id', ID],
  ] as const) {
    writeFileSync(join(bin, 'bin', name), text);
    chmodSync(join(bin, 'bin', name), 0o755);
  }
  // не ssh2.utils: его ключи ed25519 изредка не читает сам ssh2
  const { privateKey: hostKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    privateKeyEncoding: { type: 'sec1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const seen = { passwords: [] as string[], commands: [] as string[], clients: 0 };
  const sockets = new Set<ssh2.Connection>();
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    seen.clients += 1;
    sockets.add(client);
    client.on('error', () => {}).on('close', () => sockets.delete(client));
    client.on('authentication', (ctx) => {
      const allow = (password: string) => {
        seen.passwords.push(password);
        if (password === PASSWORD) ctx.accept();
        else ctx.reject(methods);
      };
      if (ctx.method === 'password' && methods.includes('password')) return allow(ctx.password);
      if (ctx.method === 'keyboard-interactive' && methods.includes('keyboard-interactive')) {
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) =>
          allow(answers[0] ?? ''),
        );
      }
      ctx.reject(methods);
    });
    client.on('session', (accept) =>
      accept().on('exec', (acceptExec, _reject, info) => {
        seen.commands.push(info.command);
        const channel = acceptExec();
        if (reply) {
          if (reply.stdout) channel.write(reply.stdout);
          if (reply.stderr) channel.stderr.write(reply.stderr);
          channel.exit(reply.code);
          return channel.end();
        }
        const child = spawn('bash', ['-c', info.command], {
          env: {
            ...process.env,
            PATH: `${join(bin, 'bin')}:${process.env.PATH}`,
            PASSWORD,
            ...(root ? { FAKE_UID: '0' } : {}),
            ...(nopasswd ? { NOPASSWD: '1' } : {}),
          },
        });
        child.stdin.on('error', () => {});
        channel.pipe(child.stdin);
        child.stdout.pipe(channel, { end: false });
        child.stderr.pipe(channel.stderr, { end: false });
        child.on('close', (code) => {
          channel.exit(code ?? 1);
          channel.end();
        });
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    /** Оборвать связь, как при потере интернета. */
    drop: () => {
      for (const client of sockets) client.end();
    },
    close: () => server.close(),
  };
}
