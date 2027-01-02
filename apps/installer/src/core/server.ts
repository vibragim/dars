import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIPv4, isIPv6 } from 'node:net';
import type { Writable } from 'node:stream';
import { InstallerError } from './errors';
import { isPublicIp } from './letter';
import { Connection, type Login } from './ssh';

/** Что лежит внутри программы: файлы сайта и сценарий сервера (build.mjs). */
export type Bundle = {
  archive: string;
  script: string;
  version: string;
  profile: string;
};

export type Job = 'install' | 'update' | 'domain' | 'mail' | 'rollback';
export type Check = {
  os: string;
  ramMb: number;
  diskMb: number;
  state: 'none' | 'live' | 'demo' | 'orphan';
  problems: string[];
  /** Программа уже ставила сюда сайт или начинала. */
  used: boolean;
};
export type Status = {
  state: string;
  job: string;
  result: '' | 'running' | 'ok' | 'fail' | 'interrupted';
  step: string;
  error: string;
  host: string;
  profile: string;
  mail: string;
  hasPrevious: boolean;
  version: string;
  healthy: boolean;
};

const DIR = '/var/lib/lectures-site';
const SCRIPT = `${DIR}/site.sh`;

export function parseAnswer(text: string): Record<string, string> {
  const answer: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trimEnd());
    if (match) answer[match[1]!] = match[2]!;
  }
  return answer;
}

/** Настройки уходят в stdin в base64: в командной строке их не видно, кавычки не страшны. */
export function encodeInput(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${Buffer.from(value, 'utf8').toString('base64')}\n`)
    .join('');
}

/** Временный адрес сайта, пока нет своего домена: 203-0-113-10.sslip.io ведёт на 203.0.113.10. */
export const temporaryHost = (ip: string) => `${ip.replaceAll('.', '-')}.sslip.io`;

/** «Мой-Сайт.рф/» → «xn--…»: люди копируют адрес из браузера. */
export function normalizeHost(raw: string): string {
  const text = raw.trim().replace(/^https?:\/\//i, '');
  try {
    const { hostname } = new URL(`https://${text}`);
    if (hostname.includes('.') && !isIPv4(hostname) && !hostname.startsWith('[')) return hostname;
  } catch {
    // ниже
  }
  throw new InstallerError('bad_HOST');
}

export async function publicIp(host: string): Promise<string> {
  if (isIPv6(host)) throw new InstallerError('address_v6');
  let ip = host;
  if (!isIPv4(host)) {
    try {
      ip = (await lookup(host, { family: 4 })).address;
    } catch {
      throw new InstallerError('address');
    }
  }
  if (!isPublicIp(ip)) throw new InstallerError('private');
  return ip;
}

/** Работа с одним сервером через deploy/site.sh. */
export class Server {
  private constructor(
    private connection: Connection,
    private readonly login: Login,
    private readonly bundle: Bundle,
    readonly ip: string,
    readonly check: Check,
  ) {}

  static async connect(
    login: Login,
    bundle: Bundle,
    { knownKey, ip }: { knownKey?: string | undefined; ip?: string } = {},
  ): Promise<Server> {
    const address = ip ?? (await publicIp(login.host));
    const connection = await Connection.open({ ...login, host: address }, knownKey);
    try {
      // проверка идёт с листа: до согласия человека на сервер ничего не записываем
      const script = await readFile(bundle.script, 'utf8');
      const { stdout, code } = await connection.asRoot('bash -s -- check', { input: script });
      const answer = parseAnswer(stdout);
      if (code !== 0 || !answer.STATE) throw new InstallerError('other');
      return new Server(connection, login, bundle, address, {
        os: answer.OS ?? '',
        ramMb: Number(answer.RAM),
        diskMb: Number(answer.DISK),
        state: answer.STATE as Check['state'],
        used: answer.USED === 'yes',
        problems: (answer.PROBLEMS ?? '').split(' ').filter(Boolean),
      });
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  get hostKey(): string {
    return this.connection.hostKey;
  }

  close(): void {
    this.connection.close();
  }

  /** Связь оборвалась: входим снова тем же паролем, но только на тот же сервер. */
  private async reconnect(): Promise<void> {
    const { hostKey } = this.connection;
    this.connection.close();
    this.connection = await Connection.open({ ...this.login, host: this.ip }, hostKey);
  }

  private async script(command: string, input?: Record<string, string>) {
    const { stdout } = await this.connection.asRoot(`bash ${SCRIPT} ${command}`, {
      ...(input ? { input: encodeInput(input) } : {}),
    });
    return parseAnswer(stdout);
  }

  /** Сценарий сервера всегда той же версии, что и программа. */
  async prepare(): Promise<void> {
    await this.put(this.bundle.script, SCRIPT);
  }

  private async put(from: string, to: string): Promise<void> {
    // сначала рядом: оборвавшаяся передача не должна оставить половину файла
    const { code } = await this.connection.asRoot(
      `umask 077 && mkdir -p ${DIR} && cat > ${to}.part && mv ${to}.part ${to}`,
      { input: createReadStream(from) },
    );
    if (code !== 0) throw new InstallerError('unpack');
  }

  async start(job: Job, input: Record<string, string> = {}): Promise<void> {
    await this.prepare();
    const now = await this.status();
    if (now.result === 'running') throw new InstallerError('busy');
    if (job === 'install' || job === 'update') {
      await this.put(this.bundle.archive, `${DIR}/site.tar.gz`);
    }
    const answer = await this.script(`start ${job}`, input);
    if (answer.STARTED !== job) throw new InstallerError(answer.ERROR ?? 'other');
  }

  install(): Promise<void> {
    return this.start('install', {
      HOST: temporaryHost(this.ip),
      PROFILE: this.bundle.profile,
      SSH_PORT: String(this.login.port),
    });
  }

  async status(): Promise<Status> {
    const a = await this.script('status');
    if (!a.STATE) throw new InstallerError('connection');
    return {
      state: a.STATE,
      job: a.JOB ?? '',
      result: (a.RESULT ?? '') as Status['result'],
      step: a.STEP ?? '',
      error: a.ERROR ?? '',
      host: a.HOST ?? '',
      profile: a.PROFILE ?? '',
      mail: a.MAIL ?? '',
      hasPrevious: a.PREVIOUS === 'yes',
      version: a.VERSION ?? '',
      healthy: a.WEB === 'healthy',
    };
  }

  /** Ждёт конца задачи. Обрыв связи её не останавливает: программа просто входит снова. */
  async wait(
    onStatus: (status: Status) => void,
    { every = 3000, reconnects = 40 }: { every?: number; reconnects?: number } = {},
  ): Promise<Status> {
    let left = reconnects;
    for (;;) {
      try {
        const status = await this.status();
        left = reconnects;
        onStatus(status);
        if (status.result !== 'running') {
          if (status.result === 'fail') throw new JobError(status.error);
          if (status.result === 'interrupted') throw new JobError('interrupted');
          return status;
        }
      } catch (error) {
        if (error instanceof JobError) throw error;
        await this.retry(error, () => (left -= 1) >= 0);
      }
      await new Promise((resolve) => setTimeout(resolve, every));
    }
  }

  private async retry(error: unknown, more: () => boolean): Promise<void> {
    const temporary = (e: unknown) =>
      e instanceof InstallerError && ['connection', 'timeout', 'refused'].includes(e.code);
    if (!temporary(error) || !more()) throw error;
    try {
      await this.reconnect();
    } catch (again) {
      // нет сети — попробуем в следующий раз; неверный пароль или другой сервер — нет
      if (!temporary(again)) throw again;
    }
  }

  async ownerLink(email: string): Promise<string> {
    await this.prepare();
    const answer = await this.script('owner-link', { EMAIL: email.trim() });
    if (!answer.LINK) throw new InstallerError(answer.ERROR ?? 'link');
    return answer.LINK;
  }

  async log(): Promise<string> {
    return (await this.connection.asRoot(`bash ${SCRIPT} log`)).stdout;
  }

  async backup(output: Writable): Promise<void> {
    await this.prepare();
    const { code } = await this.connection.asRoot(`bash ${SCRIPT} backup`, { output });
    if (code !== 0) throw new InstallerError('backup_failed');
  }
}

/** Задача на сервере закончилась неудачей (в отличие от обрыва связи). */
export class JobError extends InstallerError {}

/** Программа обновляет только сайт со своим профилем и только на более новую версию. */
export function updateState(
  status: Pick<Status, 'profile' | 'version'>,
  bundle: Pick<Bundle, 'profile' | 'version'>,
): 'other_profile' | 'available' | 'latest' {
  if (status.profile !== bundle.profile) return 'other_profile';
  return bundle.version > status.version ? 'available' : 'latest';
}
