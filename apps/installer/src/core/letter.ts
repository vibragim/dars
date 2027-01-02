/** Что удалось найти в письме хостинга. Человек видит найденное в полях и может поправить. */
export type Letter = { host?: string; user?: string; password?: string; port?: number };

const IP = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
/** После слова «логин» бывает «для входа», «SSH», «от сервера»; значение — после двоеточия. */
const VALUE = String.raw`[^\n:=]{0,40}?\s*[:=]\s*(\S+)`;
const LOGIN = new RegExp(`(?:логин|пользовател[ья]|login|user(?:name)?)${VALUE}`, 'gi');
const PASSWORD = new RegExp(`(?:пароль|password|pass)${VALUE}`, 'gi');
const PORT = /(?:порт|port)[^\n\d]{0,20}?(\d{1,5})(?!\d)/gi;
const COMMAND = /\bssh\s+(?:-p\s*(\d{1,5})\s+)?([\w.-]+)@([\w.-]+)(?:\s+-p\s*(\d{1,5}))?/i;

export function isPublicIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  return !(a === 100 && b >= 64 && b <= 127);
}

export function parseLetter(raw: string): Letter {
  // в таблицах и письмах «Логин» и значение часто стоят на соседних строках
  const text = raw
    .replace(/\u00a0/g, ' ')
    .replace(
      /(логин|пользователь|пароль|порт|login|user(?:name)?|password|port)\s*:?[ \t]*\r?\n\s*/gi,
      '$1: ',
    )
    .replace(/(логин|пользователь|пароль|login|username|password)\t+/gi, '$1: ');
  const found: Letter = {};
  const command = COMMAND.exec(text);
  const ip = [...text.matchAll(IP)].map((m) => m[0]).find(isPublicIp);
  const host = ip ?? command?.[3];
  if (host) found.host = host;

  // В письме бывают ещё логин и пароль от панели хостинга: сначала ищем вход root.
  const logins = [...text.matchAll(LOGIN)];
  const root = logins.find((m) => /^root$/i.test(clean(m[1]!)));
  const login = root ?? logins[0];
  const user = command?.[2] ?? (login && clean(login[1]!));
  if (user) found.user = user;
  const passwords = [...text.matchAll(PASSWORD)];
  const after = root && passwords.find((m) => m.index > root.index);
  const password = (after ?? passwords[0])?.[1];
  if (password) found.password = password;

  const port = Number(
    command?.[1] ?? command?.[4] ?? [...text.matchAll(PORT)].map((m) => m[1])[0] ?? NaN,
  );
  if (port > 0 && port < 65_536) found.port = port;
  return found;
}

/** Знак препинания после логина в тексте — не часть логина. Пароль так не чистим. */
const clean = (value: string) => value.replace(/[.,;]+$/, '');
