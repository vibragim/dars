import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { PgPreparedQuery } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema> & { $client: pg.Pool };

/**
 * Ошибка запроса у drizzle несёт в тексте все значения (почту, хэш пароля), а
 * Postgres в detail — значение, на котором споткнулся. Необработанную ошибку Next
 * целиком пишет в журнал сервера, поэтому значения убираем здесь, у источника:
 * остаются запрос, код и причина. Публичного места для этого у drizzle нет.
 */
type Queried = { queryWithCache: (...args: unknown[]) => Promise<unknown> };
const prepared = PgPreparedQuery.prototype as unknown as Queried & { valuesHidden?: true };
if (!prepared.valuesHidden) {
  const original = prepared.queryWithCache;
  prepared.valuesHidden = true;
  prepared.queryWithCache = async function (this: unknown, ...args) {
    try {
      return await original.apply(this, args);
    } catch (error) {
      throw hideValues(error);
    }
  };
}

function hideValues(error: unknown): unknown {
  if (!(error instanceof Error) || !('query' in error) || !('params' in error)) return error;
  const message = `Failed query: ${String(error.query)}`;
  if (error.stack) error.stack = error.stack.replace(error.message, message);
  error.message = message;
  error.params = [];
  const cause = error.cause as { detail?: string; where?: string } | undefined;
  if (cause && typeof cause === 'object') {
    delete cause.detail;
    delete cause.where;
  }
  return error;
}

/** Запрос страницы дольше не нужен никому: человек уже ушёл. */
const PAGE_QUERY_MS = 10_000;
/** Сервер базы не ответил даже отказом: столько не ждём его снова, отвечаем сразу. */
const DOWN_MS = 5_000;

/**
 * База зависла: не отказывает, а молчит. Страница делает несколько запросов
 * подряд, и каждый ждал бы полный срок. После первого такого ожидания остальные
 * получают ошибку сразу, а раз в несколько секунд один запрос проверяет, ожила ли.
 */
function failFastWhenDown(pool: pg.Pool): void {
  let downUntil = 0;
  const silent = (error: unknown) =>
    error instanceof Error &&
    /^(Query read timeout|Connection terminated due to connection timeout)$/.test(error.message);
  const seen = (error: unknown) => {
    downUntil = silent(error) ? Date.now() + DOWN_MS : 0;
  };
  pool.on('release', (error) => seen(error));
  type Done = (error: Error | undefined, client?: pg.PoolClient, release?: () => void) => void;
  const connect = pool.connect.bind(pool) as (cb: Done) => void;
  const guarded = (cb: Done) => {
    if (downUntil > 0) {
      if (Date.now() < downUntil) return cb(new Error('database: not answering'));
      downUntil = Date.now() + DOWN_MS; // этот запрос — проверка, остальные пока не ждут
    }
    connect((error, client, release) => {
      if (silent(error)) seen(error);
      cb(error, client, release);
    });
  };
  pool.connect = ((cb?: Done) =>
    cb
      ? guarded(cb)
      : new Promise((resolve, reject) =>
          guarded((error, client) => (error ? reject(error) : resolve(client!))),
        )) as pg.Pool['connect'];
}

/**
 * Пул соединений с БД. Одна инстанция на процесс. page — для страниц сайта: с
 * пределом времени на запрос; обработчикам, миграциям и копиям он не нужен.
 */
export function createDb(
  connectionString: string,
  options: { max?: number; page?: boolean; connectTimeoutMs?: number } = {},
): Database {
  const pool = new pg.Pool({
    connectionString,
    // Долгий запрос прерывает сам сервер; если он молчит, ждать перестаёт клиент.
    ...(options.page
      ? { statement_timeout: PAGE_QUERY_MS, query_timeout: PAGE_QUERY_MS + 2_000 }
      : {}),
    max: options.max ?? 10,
    // Свободного соединения нет: лучше ошибка, чем вечное ожидание всего сайта.
    connectionTimeoutMillis: options.connectTimeoutMs ?? 10_000,
    // Забытая открытая транзакция не держит соединение и блокировки.
    idle_in_transaction_session_timeout: 60_000,
  });
  // Соединение оборвалось, пока лежало в пуле (база перезапустилась). Без этого
  // обработчика Node завершает весь процесс; пул сам откроет новое соединение.
  pool.on('error', (error: Error & { code?: string }) => {
    console.error('database: idle connection lost', error.code ?? error.name);
  });
  // То же для соединения, занятого запросом: сам запрос вернёт ошибку, а событие
  // без обработчика завершило бы процесс.
  pool.on('connect', (client) => {
    client.on('error', (error: Error & { code?: string }) => {
      console.error('database: connection lost', error.code ?? error.name);
    });
  });
  if (options.page) failFastWhenDown(pool);
  return drizzle(pool, { schema }) as Database;
}
