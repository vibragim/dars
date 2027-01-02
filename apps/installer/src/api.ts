import type { ErrorCode } from './core/errors';
import type { Check, Status } from './core/server';
import type { Letter } from './core/letter';

/** Договор между окном и главным процессом. Окно само к серверу не обращается. */
export type SavedServer = { ip: string; port: number; user: string; site: string; email: string };
export type Info = { title: string; version: string; saved: SavedServer[] };
export type View = {
  ip: string;
  /** Адрес, который сайт получит при установке. */
  temporaryHost: string;
  check: Check;
  status: Status | null;
  update: 'other_profile' | 'available' | 'latest';
  email: string;
};
export type ConnectForm = {
  host: string;
  user: string;
  password: string;
  port: string;
  /** Человек подтвердил, что переустановил сервер. */
  trust: boolean;
};
export type MailForm = { email: string; password: string; server: string; to: string };

export type Api = {
  info(): Info;
  parseLetter(text: string): Letter;
  mailServer(email: string): string | null;
  connect(form: ConnectForm): View;
  disconnect(): void;
  refresh(): View;
  install(): View;
  update(): View;
  rollback(): View;
  /** Дождаться задачи, которая уже идёт на сервере. */
  resume(): View;
  domain(host: string): View;
  mail(form: MailForm): View;
  /** Открывается ли сайт с этого компьютера. */
  reachable(): boolean;
  /** Создаёт одноразовую ссылку и открывает её в браузере. */
  ownerLink(email: string): string;
  openSite(): void;
  openHelp(topic: string): void;
  /** Имя сохранённого файла или null, если человек передумал. */
  backup(): string | null;
  saveLog(): string | null;
};
export type Reply<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; text: string };
export type Bridge = {
  call<K extends keyof Api>(
    name: K,
    ...args: Parameters<Api[K]>
  ): Promise<Reply<ReturnType<Api[K]>>>;
  onStatus(listener: (status: Status) => void): void;
};
