import { asc, eq, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';

const { serviceStatus, mediaAssets, siteUpdate } = schema;

/**
 * Живы ли фоновые службы. Каждая раз в полминуты отмечается в service_status;
 * если отметок нет дольше срока, кабинет и мониторинг говорят о сбое, а не
 * показывают бесконечное «обрабатывается».
 */
export const SERVICES = ['media', 'import', 'backup', 'notify'] as const;
export type ServiceName = (typeof SERVICES)[number];

export const HEARTBEAT_MS = 30_000;
const MINUTE = 60_000;
/** Через сколько молчания служба считается остановленной. */
export const STALE_AFTER_MS: Record<ServiceName, number> = {
  media: 5 * MINUTE,
  import: 5 * MINUTE,
  // копия делается раз в сутки: ждём с запасом на долгую выгрузку
  backup: 30 * 60 * MINUTE,
  // письма авторам вопросов (ADR 0018)
  notify: 5 * MINUTE,
};

export type ServiceHealth = {
  name: ServiceName;
  /** never — ни разу не запускалась; stale — молчит; failed — работает, но с ошибкой. */
  state: 'ok' | 'never' | 'stale' | 'failed';
  lastOkAt: Date | null;
  error: string | null;
};

/** Копия базы готова, но часть файлов хранилище не отдало. */
export const FILES_FAILED = 'files_failed';

/**
 * Отметка «я жив»; ok: false — последний проход не удался, error — код без личных
 * данных. ok: true и error — работа сделана, но не вся (FILES_FAILED).
 */
export async function beat(
  db: Database,
  name: ServiceName,
  result: { ok: boolean; error?: string | undefined } = { ok: true },
  now = new Date(),
): Promise<void> {
  const row = {
    ok: result.ok,
    seenAt: now,
    error: (result.error ?? (result.ok ? null : 'error'))?.slice(0, 100) ?? null,
    ...(result.ok ? { lastOkAt: now } : {}),
  };
  await db
    .insert(serviceStatus)
    .values({ name, ...row })
    .onConflictDoUpdate({ target: serviceStatus.name, set: row });
}

export async function serviceHealth(db: Database, now = new Date()): Promise<ServiceHealth[]> {
  const rows = await db.select().from(serviceStatus);
  return SERVICES.map((name) => {
    const row = rows.find((r) => r.name === name);
    if (!row) return { name, state: 'never', lastOkAt: null, error: null };
    // у копии важно, когда она удалась, а не когда служба отметилась
    const last = name === 'backup' ? (row.lastOkAt ?? row.seenAt) : row.seenAt;
    const stale = now.getTime() - last.getTime() > STALE_AFTER_MS[name];
    return {
      name,
      state: stale ? 'stale' : row.ok ? 'ok' : 'failed',
      lastOkAt: row.lastOkAt,
      error: row.error,
    };
  });
}

/** Последняя копия сделана, но не со всеми файлами. */
export const backupIncomplete = (health: readonly ServiceHealth[]): boolean =>
  health.some((s) => s.name === 'backup' && s.state === 'ok' && s.error === FILES_FAILED);

/** Сколько минут ждёт обработки самый старый файл; 0 — очереди нет. */
export async function mediaQueueMinutes(db: Database, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ at: mediaAssets.updatedAt })
    .from(mediaAssets)
    .where(eq(mediaAssets.status, 'uploaded'))
    .orderBy(asc(mediaAssets.updatedAt))
    .limit(1);
  return row ? Math.max(0, Math.floor((now.getTime() - row.at.getTime()) / MINUTE)) : 0;
}

/** Дольше стольких минут файл в очереди не ждёт, если обработчик работает. */
const QUEUE_DELAYED_MIN = 10;

/** Обработка файлов задерживается: кабинет не обещает «меньше минуты». */
export async function mediaDelayed(db: Database, now = new Date()): Promise<boolean> {
  const media = (await serviceHealth(db, now)).find((s) => s.name === 'media');
  if (media?.state === 'stale' || media?.state === 'failed') return true;
  return (await mediaQueueMinutes(db, now)) > QUEUE_DELAYED_MIN;
}

/** Сайт пробовал обновиться и остался на прежней версии (ADR 0036). */
export async function updateFailed(db: Database): Promise<boolean> {
  const [row] = await db
    .select({
      error: siteUpdate.error,
      now: siteUpdate.currentVersion,
      to: siteUpdate.latestVersion,
    })
    .from(siteUpdate)
    .where(eq(siteUpdate.state, 'fail'));
  // не смогли только проверить — не сбой; версию с тех пор поставили — уже прошло
  return row !== undefined && row.error !== 'check' && (row.to ?? '') > (row.now ?? '');
}

/**
 * Что показать команде на «Сегодня». Службы, которые ни разу не запускали, не
 * считаем сбоем: копии, например, могут делать другим способом.
 */
export async function cabinetProblems(
  db: Database,
  now = new Date(),
): Promise<Array<'media' | 'import' | 'backup' | 'backup_files' | 'notify' | 'update'>> {
  const health = await serviceHealth(db, now);
  const down = health.filter(
    (s) => s.name !== 'media' && (s.state === 'stale' || s.state === 'failed'),
  );
  return [
    ...((await mediaDelayed(db, now)) ? (['media'] as const) : []),
    ...down.map((s) => s.name),
    ...(backupIncomplete(health) ? (['backup_files'] as const) : []),
    ...((await updateFailed(db)) ? (['update'] as const) : []),
  ];
}

/** Отмечаться, пока идёт долгая работа: часовая лекция обрабатывается дольше срока. */
export function startHeartbeat(
  db: Database,
  name: ServiceName,
  current: () => { ok: boolean; error?: string | undefined },
): () => void {
  const tick = () => void beat(db, name, current()).catch(() => undefined);
  tick();
  const timer = setInterval(tick, HEARTBEAT_MS);
  return () => clearInterval(timer);
}

export async function databaseAnswers(db: Database, timeoutMs = 3000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
