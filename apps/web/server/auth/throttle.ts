import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';

const { authThrottle } = schema;

type Scope = 'login_account' | 'login_ip' | 'mail_address' | 'mail_ip' | 'code_address';

/** Правила ограничений (раздел «Безопасность» мастер-промта). */
export const LIMITS = {
  login_account: { windowMs: 24 * 3_600_000, maxBeforeLock: 5, captchaAfter: 3 },
  login_ip: { windowMs: 15 * 60_000, maxBeforeLock: 30, captchaAfter: 10 },
  mail_address: { windowMs: 3_600_000, max: 5 },
  // одна сеть — это и мечеть с общим Wi-Fi, и сотни абонентов мобильного оператора
  mail_ip: { windowMs: 3_600_000, max: 30 },
  // сверх пяти попыток на письмо: перебирать код новыми письмами сутки подряд нельзя
  code_address: { windowMs: 24 * 3_600_000, max: 20 },
} as const;

export const BASE_LOCK_MS = 15 * 60_000;
export const MAX_LOCK_MS = 24 * 3_600_000;

type Row = { failures: number; windowStartedAt: Date; lockedUntil: Date | null };

async function read(db: Database, scope: Scope, key: string, now: Date): Promise<Row> {
  const [row] = await db
    .select({
      failures: authThrottle.failures,
      windowStartedAt: authThrottle.windowStartedAt,
      lockedUntil: authThrottle.lockedUntil,
    })
    .from(authThrottle)
    .where(and(eq(authThrottle.scope, scope), eq(authThrottle.key, key)));
  if (!row || now.getTime() - row.windowStartedAt.getTime() > LIMITS[scope].windowMs) {
    return { failures: 0, windowStartedAt: now, lockedUntil: row?.lockedUntil ?? null };
  }
  return row;
}

/** Атомарно увеличивает счётчик (с учётом окна) и возвращает новое значение. */
async function bump(db: Database, scope: Scope, key: string, now: Date): Promise<number> {
  const windowStart = new Date(now.getTime() - LIMITS[scope].windowMs);
  const [row] = await db
    .insert(authThrottle)
    .values({ scope, key, failures: 1, windowStartedAt: now })
    .onConflictDoUpdate({
      target: [authThrottle.scope, authThrottle.key],
      set: {
        failures: sql`CASE WHEN ${authThrottle.windowStartedAt} < ${windowStart.toISOString()}::timestamptz THEN 1 ELSE ${authThrottle.failures} + 1 END`,
        windowStartedAt: sql`CASE WHEN ${authThrottle.windowStartedAt} < ${windowStart.toISOString()}::timestamptz THEN ${now.toISOString()}::timestamptz ELSE ${authThrottle.windowStartedAt} END`,
      },
    })
    .returning({ failures: authThrottle.failures });
  return row?.failures ?? 1;
}

async function reset(db: Database, scope: Scope, key: string): Promise<void> {
  await db
    .delete(authThrottle)
    .where(and(eq(authThrottle.scope, scope), eq(authThrottle.key, key)));
}

export type LoginGate =
  { kind: 'ok'; captchaRequired: boolean } | { kind: 'locked'; retryAfterSec: number };

/** Можно ли сейчас пытаться войти по этому email (ключ — HMAC email) и с этого IP. */
export async function checkLogin(
  db: Database,
  accountKey: string,
  ipKey: string,
  now: Date,
): Promise<LoginGate> {
  const [account, ip] = [
    await read(db, 'login_account', accountKey, now),
    await read(db, 'login_ip', ipKey, now),
  ];
  const lockedUntil = Math.max(account.lockedUntil?.getTime() ?? 0, ip.lockedUntil?.getTime() ?? 0);
  if (lockedUntil > now.getTime()) {
    return { kind: 'locked', retryAfterSec: Math.ceil((lockedUntil - now.getTime()) / 1000) };
  }
  return {
    kind: 'ok',
    captchaRequired:
      account.failures >= LIMITS.login_account.captchaAfter ||
      ip.failures >= LIMITS.login_ip.captchaAfter,
  };
}

type Reserved = { failures: number; lockedUntil: Date | null };

/**
 * Занять попытку до проверки пароля: счётчик растёт сразу, как после неудачи, а
 * при успехе его возвращают. Всё делает один запрос: из сотни одновременных
 * попыток до замка дойдут ровно maxBeforeLock, остальные получат null («закрыто»).
 */
async function reserve(
  db: Database,
  scope: 'login_account' | 'login_ip',
  key: string,
  now: Date,
): Promise<Reserved | null> {
  const { windowMs, maxBeforeLock } = LIMITS[scope];
  const at = sql`${now.toISOString()}::timestamptz`;
  const fresh = sql`${authThrottle.windowStartedAt} < ${new Date(now.getTime() - windowMs).toISOString()}::timestamptz`;
  const next = sql`(CASE WHEN ${fresh} THEN 1 ELSE ${authThrottle.failures} + 1 END)`;
  // по аккаунту каждая следующая пятёрка удваивает паузу (до суток), по сети пауза одна
  const doublings =
    scope === 'login_account' ? sql`least(${next} / ${maxBeforeLock}::int - 1, 10)` : sql`0`;
  const [row] = await db
    .insert(authThrottle)
    .values({ scope, key, failures: 1, windowStartedAt: now })
    .onConflictDoUpdate({
      target: [authThrottle.scope, authThrottle.key],
      set: {
        failures: next,
        windowStartedAt: sql`CASE WHEN ${fresh} THEN ${at} ELSE ${authThrottle.windowStartedAt} END`,
        lockedUntil: sql`CASE WHEN ${next} % ${maxBeforeLock}::int = 0
          THEN ${at} + least(${BASE_LOCK_MS}::float8 * power(2, ${doublings}), ${MAX_LOCK_MS}::float8) * interval '1 millisecond'
          ELSE NULL END`,
      },
      setWhere: sql`${authThrottle.lockedUntil} IS NULL OR ${authThrottle.lockedUntil} <= ${at}`,
    })
    .returning({ failures: authThrottle.failures, lockedUntil: authThrottle.lockedUntil });
  return row ?? null;
}

/** Вернуть занятую попытку: она не была неудачной. Замок, который поставила она же, снимается. */
async function refund(db: Database, scope: Scope, key: string, mine?: Reserved): Promise<void> {
  await db
    .update(authThrottle)
    .set({
      failures: sql`greatest(${authThrottle.failures} - 1, 0)`,
      ...(mine?.lockedUntil
        ? {
            lockedUntil: sql`CASE WHEN ${authThrottle.lockedUntil} = ${mine.lockedUntil.toISOString()}::timestamptz THEN NULL ELSE ${authThrottle.lockedUntil} END`,
          }
        : {}),
    })
    .where(and(eq(authThrottle.scope, scope), eq(authThrottle.key, key)));
}

export type LoginAttempt =
  | { kind: 'locked'; retryAfterSec: number }
  | {
      kind: 'ok';
      /** Прежних неудач столько, что нужна капча. */
      captchaRequired: boolean;
      /** Если попытка неудачная: пауза аккаунта, которую она поставила. */
      accountLockedMs: number | null;
      /** Пароль верный: счётчик аккаунта обнуляется, сети — возвращается. */
      succeed: () => Promise<void>;
      /** Пароль не проверяли: попытка не считается. */
      cancel: () => Promise<void>;
    };

/**
 * Начать попытку входа. После 5 неудач по аккаунту — пауза 15 минут, каждая
 * следующая пятёрка удваивает паузу (до суток). Если попытка не удалась, больше
 * ничего делать не нужно: она уже посчитана.
 */
export async function beginLogin(
  db: Database,
  accountKey: string,
  ipKey: string,
  now: Date,
): Promise<LoginAttempt> {
  const locked = async (): Promise<LoginAttempt> => {
    const gate = await checkLogin(db, accountKey, ipKey, now);
    return gate.kind === 'locked' ? gate : { kind: 'locked', retryAfterSec: 1 };
  };
  const account = await reserve(db, 'login_account', accountKey, now);
  if (!account) return locked();
  const ip = await reserve(db, 'login_ip', ipKey, now);
  if (!ip) {
    await refund(db, 'login_account', accountKey, account);
    return locked();
  }
  return {
    kind: 'ok',
    captchaRequired:
      account.failures > LIMITS.login_account.captchaAfter ||
      ip.failures > LIMITS.login_ip.captchaAfter,
    accountLockedMs: account.lockedUntil ? account.lockedUntil.getTime() - now.getTime() : null,
    succeed: async () => {
      await reset(db, 'login_account', accountKey);
      await refund(db, 'login_ip', ipKey, ip);
    },
    cancel: async () => {
      await refund(db, 'login_account', accountKey, account);
      await refund(db, 'login_ip', ipKey, ip);
    },
  };
}

export async function recordLoginSuccess(db: Database, accountKey: string): Promise<void> {
  await reset(db, 'login_account', accountKey);
}

/** Не больше 5 писем в час на адрес и 30 на сеть. true — можно отправить. */
export async function allowMail(
  db: Database,
  addressKey: string,
  ipKey: string,
  now: Date,
): Promise<boolean> {
  // сначала занять место, потом решать: одновременные запросы не проскочат вместе
  if ((await bump(db, 'mail_address', addressKey, now)) > LIMITS.mail_address.max) return false;
  if ((await bump(db, 'mail_ip', ipKey, now)) > LIMITS.mail_ip.max) {
    await refund(db, 'mail_address', addressKey); // письмо не ушло: адрес ни при чём
    return false;
  }
  return true;
}

/** Можно ли проверить ещё один код из письма для этого адреса. Ссылка из письма работает и без кода. */
export async function allowCode(db: Database, addressKey: string, now: Date): Promise<boolean> {
  return (await bump(db, 'code_address', addressKey, now)) <= LIMITS.code_address.max;
}

export async function clearCodes(db: Database, addressKey: string): Promise<void> {
  await reset(db, 'code_address', addressKey);
}
