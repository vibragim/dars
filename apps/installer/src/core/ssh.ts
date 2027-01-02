import { createHash } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Client, type AuthHandlerMiddleware, type ClientChannel } from 'ssh2';
import { InstallerError } from './errors';

export type Login = { host: string; port: number; user: string; password: string };
export type Output = { code: number; stdout: string; stderr: string };

/** Как в самом ssh: SHA256:… — отпечаток можно сверить с панелью хостинга. */
export const fingerprint = (key: Buffer) =>
  `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;

export const quote = (text: string) => `'${text.replaceAll("'", String.raw`'\''`)}'`;

/** Больше этого в память не берём: ответы сценария короткие. */
const MAX_OUTPUT = 1_000_000;

/**
 * Соединение с сервером. Пароль живёт только в памяти: в командную строку, журнал и
 * на диск не попадает.
 */
export class Connection {
  private constructor(
    private readonly client: Client,
    private readonly password: string,
    readonly hostKey: string,
    private root: 'root' | 'sudo' | 'sudo-password' = 'root',
  ) {}

  /**
   * knownKey — отпечаток с прошлого раза. Если сервер другой, соединение рвётся до
   * того, как пароль отправлен.
   */
  static async open(login: Login, knownKey?: string): Promise<Connection> {
    let hostKey = '';
    let keyChanged = false;
    let offered: string[] | null = null;
    const client = new Client();
    // ошибка после закрытия соединения иначе завершила бы программу
    client.on('error', () => {});
    const { password } = login;
    let tried = false;
    // Одна попытка пароля за одно нажатие: после нескольких ошибок сервер закрывает доступ.
    const authHandler: AuthHandlerMiddleware = (left, _partial, next) => {
      if (left === null) return next('none' as never);
      offered = left as string[];
      if (tried) return next(false as never);
      tried = true;
      const username = login.user;
      if (offered.includes('password')) return next({ type: 'password', username, password });
      if (offered.includes('keyboard-interactive')) {
        return next({
          type: 'keyboard-interactive',
          username,
          prompt: (_name, _text, _lang, prompts, finish) => finish(prompts.map(() => password)),
        });
      }
      return next(false as never);
    };
    await new Promise<void>((resolve, reject) => {
      client
        .once('ready', resolve)
        .once('error', (error: Error & { level?: string; code?: string }) => {
          if (keyChanged) return reject(new InstallerError('host_key'));
          if (error.level === 'client-authentication') {
            const byPassword =
              !offered || offered.includes('password') || offered.includes('keyboard-interactive');
            return reject(new InstallerError(byPassword ? 'auth' : 'key_only'));
          }
          reject(new InstallerError(networkProblem(error)));
        })
        .once('close', () => reject(new InstallerError('connection')))
        .connect({
          host: login.host,
          port: login.port,
          username: login.user,
          authHandler,
          readyTimeout: 25_000,
          keepaliveInterval: 10_000,
          keepaliveCountMax: 6,
          hostVerifier: (key: Buffer) => {
            hostKey = fingerprint(key);
            keyChanged = knownKey !== undefined && knownKey !== hostKey;
            return !keyChanged;
          },
        });
    });
    const connection = new Connection(client, password, hostKey);
    try {
      await connection.findRoot();
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  /** Кто мы на сервере: root, sudo без пароля или sudo с паролем. */
  private async findRoot(): Promise<void> {
    const who = await this.exec('id -u');
    if (/password.*(expired|change)|required to change/i.test(who.stderr + who.stdout)) {
      throw new InstallerError('password_expired');
    }
    if (who.stdout.trim() === '0') return;
    if (who.code !== 0) throw new InstallerError('sudo');
    // -k: не считаться с тем, что пароль уже вводили; иначе следующая команда могла бы спросить его
    if ((await this.exec('sudo -k -n true')).code === 0) {
      this.root = 'sudo';
      return;
    }
    this.root = 'sudo-password';
    if ((await this.asRoot('true')).code !== 0) throw new InstallerError('sudo');
  }

  /** Команда от root. input уходит команде в stdin. */
  asRoot(
    script: string,
    { input, output }: { input?: string | Readable; output?: Writable } = {},
  ): Promise<Output> {
    if (this.root === 'root') return this.exec(`bash -c ${quote(script)}`, { input, output });
    if (this.root === 'sudo') {
      return this.exec(`sudo -n bash -c ${quote(script)}`, { input, output });
    }
    // sudo сам забирает из stdin ровно одну строку, остальное достаётся команде
    return this.exec(`sudo -k -S -p '' bash -c ${quote(script)}`, {
      first: `${this.password}\n`,
      input,
      output,
    });
  }

  private exec(
    command: string,
    {
      first,
      input,
      output,
    }: {
      first?: string;
      input?: string | Readable | undefined;
      output?: Writable | undefined;
    } = {},
  ): Promise<Output> {
    return new Promise((resolve, reject) => {
      const lost = () => reject(new InstallerError('connection'));
      this.client.once('close', lost);
      const done = () => this.client.off('close', lost);
      const started = (error: Error | undefined, channel: ClientChannel) => {
        if (error) {
          done();
          return reject(new InstallerError('connection'));
        }
        let stdout = '';
        let stderr = '';
        let code = -1;
        channel.stderr.setEncoding('utf8').on('data', (part: string) => {
          if (stderr.length < MAX_OUTPUT) stderr += part;
        });
        let written: Promise<void> = Promise.resolve();
        if (output) {
          written = pipeline(channel, output);
          written.catch(() => channel.close());
        } else {
          channel.setEncoding('utf8').on('data', (part: string) => {
            if (stdout.length < MAX_OUTPUT) stdout += part;
          });
        }
        channel.on('exit', (exit: number | null) => {
          code = exit ?? -1;
        });
        channel.on('close', () => {
          done();
          written.then(
            () => resolve({ code, stdout, stderr }),
            () => reject(new InstallerError('save')),
          );
        });
        // команда могла закончиться, не дочитав ввод: это покажет её код
        channel.on('error', () => {});
        if (first) channel.write(first);
        if (input === undefined || typeof input === 'string') channel.end(input ?? '');
        else pipeline(input, channel).catch(() => channel.close());
      };
      try {
        this.client.exec(command, started);
      } catch {
        done();
        reject(new InstallerError('connection'));
      }
    });
  }

  close(): void {
    this.client.end();
  }
}

function networkProblem(error: { code?: string; level?: string }): string {
  if (error.level === 'client-timeout') return 'timeout';
  switch (error.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EINVAL':
      return 'address';
    case 'ECONNREFUSED':
      return 'refused';
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'timeout';
    default:
      return 'connection';
  }
}
