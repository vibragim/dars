import { spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createDb } from '@it/db';
import { createS3Storage, s3ConfigFrom, type ObjectStorage } from './storage';

/**
 * Резервная копия: база целиком (pg_dump) и файлы уроков. Копия считается
 * сделанной только после пробного восстановления: дамп разворачивается во
 * временную базу, и в ней сверяется число строк. Непроверенная копия хуже, чем
 * её отсутствие, — на неё надеются.
 *
 * Файлы (аудио, PDF, логотипы) не меняются после загрузки, поэтому копируются
 * только новые. Удалённые на сайте файлы остаются в копии.
 */
export interface BackupTarget {
  put(key: string, path: string): Promise<void>;
  /** Ключ → размер. Недописанные файлы видны только среди непроверенных копий. */
  list(prefix: string): Promise<Map<string, number>>;
  fetch(key: string, path: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Папка на диске: подключённый диск или сетевая папка. */
export function directoryTarget(root: string): BackupTarget {
  const at = (key: string) => {
    const path = join(root, ...key.split('/'));
    const inside = relative(root, path);
    if (!inside || inside.startsWith('..')) throw new Error('backup: bad key');
    return path;
  };
  return {
    async put(key, path) {
      const to = at(key);
      // в дампе почты и хэши паролей: читать копии может только тот, от чьего имени служба
      await mkdir(dirname(to), { recursive: true, mode: 0o700 });
      // сначала рядом, потом переименовать: оборванное копирование не выглядит готовым
      await copyFile(path, `${to}.part`);
      await chmod(`${to}.part`, 0o600);
      await rename(`${to}.part`, to);
    },
    async list(prefix) {
      const out = new Map<string, number>();
      const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        },
      );
      for (const e of entries) {
        if (!e.isFile()) continue;
        const path = join(e.parentPath, e.name);
        const key = relative(root, path).split(sep).join('/');
        if (e.name.endsWith('.part') && prefix !== UNCHECKED_PREFIX) continue;
        if (key.startsWith(prefix)) out.set(key, (await stat(path)).size);
      }
      return out;
    },
    fetch: (key, path) => copyFile(at(key), path),
    remove: (key) => rm(at(key), { force: true }),
  };
}

/** Второе хранилище S3 — лучше у другого провайдера (в РФ). */
export function storageTarget(storage: ObjectStorage): BackupTarget {
  return {
    put: (key, path) => storage.uploadFile(key, path, 'application/octet-stream'),
    list: (prefix) => storage.list(prefix),
    fetch: (key, path) => storage.downloadToFile(key, path),
    remove: (key) => storage.delete(key),
  };
}

/**
 * Куда складывать копии и откуда брать файлы сайта — из окружения. Строка — что
 * не так с настройкой.
 */
export function backupFrom(
  env: Record<string, string | undefined>,
): { target: BackupTarget; storage: ObjectStorage | null } | string {
  const media = s3ConfigFrom(env, 'S3_');
  const s3 = s3ConfigFrom(env, 'BACKUP_S3_');
  if (s3 && media && s3.endpoint === media.endpoint && s3.bucket === media.bucket) {
    return 'BACKUP_S3_* указывает на то же хранилище, что и S3_*: это не резервная копия';
  }
  const target = s3
    ? storageTarget(createS3Storage(s3))
    : env.BACKUP_DIR
      ? directoryTarget(env.BACKUP_DIR)
      : null;
  if (!target) return 'Не задано, куда складывать копии: BACKUP_S3_* или BACKUP_DIR в .env';
  return { target, storage: media ? createS3Storage(media) : null };
}

/** Пароль базы передаём через окружение: в списке процессов его не видно. */
function pgEnv(url: string): { env: NodeJS.ProcessEnv; database: string } {
  const u = new URL(url);
  const env = {
    ...process.env,
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    ...(u.searchParams.get('sslmode') ? { PGSSLMODE: u.searchParams.get('sslmode')! } : {}),
  };
  return { env, database: decodeURIComponent(u.pathname.slice(1)) };
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let tail = '';
    child.stderr.on('data', (d: Buffer) => (tail = (tail + d.toString()).slice(-500)));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${code}: ${tail.trim()}`)),
    );
  });
}

/** Таблицы, по которым сверяем копию: содержание сайта и люди. */
const CHECKED = ['content_items', 'collections', 'collection_items', 'users', 'site_settings'];

type Client = { query<R extends object>(text: string): Promise<{ rows: R[] }>; release(): void };

/** Одно соединение; пул закрывается вместе с ним. */
async function connect(url: string): Promise<{ client: Client; end: () => Promise<void> }> {
  const pool = createDb(url, { max: 1 }).$client;
  const client = await pool.connect();
  return {
    client,
    end: async () => {
      client.release();
      await pool.end();
    },
  };
}

async function counts(client: Client): Promise<string> {
  const out: string[] = [];
  for (const table of CHECKED) {
    const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
    out.push(`${table}=${rows[0]!.n}`);
  }
  return out.join(' ');
}

/**
 * Дамп базы вместе с числом строк в тот же момент: снимок один, поэтому правка
 * во время выгрузки не выглядит потерей.
 */
async function dump(url: string, path: string): Promise<string> {
  const { client, end } = await connect(url);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    const { env, database } = pgEnv(url);
    await run(
      'pg_dump',
      ['--format=custom', `--snapshot=${rows[0]!.id}`, `--file=${path}`, database],
      env,
    );
    return await counts(client);
  } finally {
    await end();
  }
}

/** Пробное восстановление во временную базу на том же сервере; база удаляется всегда. */
export async function verifyDump(url: string, path: string): Promise<string> {
  const name = `backup_check_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const { client: admin, end } = await connect(url);
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      const there = new URL(url);
      there.pathname = `/${name}`;
      return await restoreDump(there.toString(), path);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
  } finally {
    await end();
  }
}

/** Развернуть дамп в пустую базу и посчитать строки. */
export async function restoreDump(url: string, path: string): Promise<string> {
  const { env, database } = pgEnv(url);
  await run('pg_restore', ['--no-owner', '--exit-on-error', `--dbname=${database}`, path], env);
  const { client, end } = await connect(url);
  try {
    return await counts(client);
  } finally {
    await end();
  }
}

/** Таблиц нет: восстанавливать можно только сюда, чтобы не затереть рабочую базу. */
export async function isEmptyDatabase(url: string): Promise<boolean> {
  const { client, end } = await connect(url);
  try {
    const { rows } = await client.query<{ n: string }>(
      "SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public'",
    );
    return rows[0]!.n === '0';
  } finally {
    await end();
  }
}

export const DB_PREFIX = 'db/';
/** Сюда копия ложится до пробного восстановления: оборванную не примут за готовую. */
export const UNCHECKED_PREFIX = 'unchecked/';
export const FILES_PREFIX = 'files/';

/**
 * Какие копии базы хранить: последнюю за каждый из 14 дней, по одной за
 * шесть месяцев и три самые новые. Дольше полугода нельзя: в копиях остаются данные
 * удалённых аккаунтов (152-ФЗ, ст. 21 ч. 6; ADR 0030). Считаем дни, а не копии: повторы после сбоя не вытеснят прошлые дни.
 */
export function expired(keys: string[]): string[] {
  const sorted = [...keys].sort().reverse(); // имя начинается с даты: сначала новые
  const keep = new Set(sorted.slice(0, 3));
  const days = new Set<string>();
  for (const key of sorted) {
    const day = key.slice(DB_PREFIX.length, DB_PREFIX.length + 10);
    if (days.size < 14 && !days.has(day)) {
      days.add(day);
      keep.add(key);
    }
  }
  const months = new Set<string>();
  for (const key of sorted) {
    const month = key.slice(DB_PREFIX.length, DB_PREFIX.length + 7);
    if (months.size < 6 && !months.has(month)) {
      months.add(month);
      keep.add(key);
    }
  }
  return sorted.filter((k) => !keep.has(k));
}

/** Копия с проверкой столько не идёт: более старое осталось от прерванной. */
const LEFTOVER_MS = 6 * 3_600_000;

/** Убрать, что осталось от копии, прерванной выключением: базу для пробы, файлы, дампы. */
async function cleanLeftovers(url: string, target: BackupTarget, now: number): Promise<void> {
  const before = now - LEFTOVER_MS;
  const { client, end } = await connect(url);
  try {
    const { rows } = await client.query<{ name: string }>(
      "SELECT datname AS name FROM pg_database WHERE datname ~ '^backup_check_([0-9]{13}_)?[0-9a-f]+$'",
    );
    for (const { name } of rows) {
      const at = Number(/^backup_check_(\d{13})_/.exec(name)?.[1] ?? 0); // без времени — прежний вид
      if (at < before) await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
  } finally {
    await end();
  }
  for (const key of (await target.list(UNCHECKED_PREFIX)).keys()) {
    const at = Date.parse(
      key
        .slice(UNCHECKED_PREFIX.length)
        .replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d).*$/, '$1T$2:$3:$4Z'),
    );
    if (!(at >= before)) await target.remove(key);
  }
  for (const name of await readdir(tmpdir())) {
    if (!/^backup-\w{6}$/.test(name)) continue;
    const path = join(tmpdir(), name);
    const info = await stat(path).catch(() => null);
    if (info?.isDirectory() && info.mtimeMs < before) {
      await rm(path, { recursive: true, force: true });
    }
  }
}

/** Вернуть в хранилище файлы, которых там нет. Повторять можно сколько угодно. */
export async function restoreFiles(
  target: BackupTarget,
  storage: ObjectStorage,
): Promise<{ restored: number; failed: number }> {
  const dir = await mkdtemp(join(tmpdir(), 'restore-'));
  const result = { restored: 0, failed: 0 };
  try {
    const have = await storage.list('');
    for (const [name, size] of await target.list(FILES_PREFIX)) {
      const original = name.slice(FILES_PREFIX.length);
      if (have.get(original) === size) continue;
      const file = join(dir, 'file');
      try {
        await target.fetch(name, file);
        await storage.uploadFile(original, file, 'application/octet-stream');
        result.restored += 1;
      } catch {
        result.failed += 1; // остальные файлы это не задерживает
      }
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type BackupReport = {
  key: string;
  bytes: number;
  rows: string;
  newFiles: number;
  /** Файлы, которые хранилище не отдало: в копии их нет, остальные на месте. */
  failedFiles: number;
};

export async function runBackup(deps: {
  databaseUrl: string;
  target: BackupTarget;
  /** Хранилище файлов уроков; null — файлы копирует кто-то другой. */
  storage: ObjectStorage | null;
  now?: () => Date;
}): Promise<BackupReport> {
  const { target, storage } = deps;
  const at = deps.now?.() ?? new Date();
  await cleanLeftovers(deps.databaseUrl, target, at.getTime());
  const dir = await mkdtemp(join(tmpdir(), 'backup-'));
  try {
    const path = join(dir, 'db.dump');
    const before = await dump(deps.databaseUrl, path);
    const { size } = await stat(path);
    const name = `${at.toISOString().slice(0, 19).replace(/:/g, '-')}.dump`;
    const key = DB_PREFIX + name;
    const unchecked = UNCHECKED_PREFIX + name;
    try {
      await target.put(unchecked, path);
      // проверяем то, что действительно лежит в копии, а не исходный файл рядом
      const back = join(dir, 'back.dump');
      await target.fetch(unchecked, back);
      const after = await verifyDump(deps.databaseUrl, back);
      if (after !== before) throw new Error(`backup: rows differ: ${before} / ${after}`);
      // в готовые попадает ровно то, что прошло проверку
      await target.put(key, back);
      if ((await target.list(key)).get(key) !== size) {
        await target.remove(key);
        throw new Error('backup: stored copy is incomplete');
      }
    } finally {
      await target.remove(unchecked).catch(() => undefined); // уберёт следующая копия
    }

    // до файлов: пока хранилище не отвечает, копии базы повторяются и копились бы на диске
    for (const old of expired([...(await target.list(DB_PREFIX)).keys()])) await target.remove(old);

    let newFiles = 0;
    let failedFiles = 0;
    if (storage) {
      const have = await target.list(FILES_PREFIX);
      for (const [name, bytes] of await storage.list('')) {
        if (have.get(FILES_PREFIX + name) === bytes) continue;
        const file = join(dir, 'file');
        try {
          await storage.downloadToFile(name, file);
        } catch (error) {
          // один нечитаемый файл не останавливает копию остальных; удалённый за это
          // время (урок стёрли) — не сбой; молчит всё хранилище — это сбой копии
          if ((await storage.head(name)) === null) continue;
          failedFiles += 1;
          console.error(`backup: файл не прочитан: ${name}: ${(error as Error).name}`);
          continue;
        }
        await target.put(FILES_PREFIX + name, file);
        await rm(file, { force: true });
        newFiles += 1;
      }
    }
    return { key, bytes: size, rows: before, newFiles, failedFiles };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Когда делать следующую копию: в первую ночь после последней удачной. Если это
 * время уже прошло (сервер был выключен), копия делается сразу.
 */
export function nextBackupAt(lastOkAt: Date | null, now: Date, hourUtc = 0): Date {
  if (!lastOkAt) return now;
  const next = new Date(lastOkAt);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (next <= lastOkAt) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}
