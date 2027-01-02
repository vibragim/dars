import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, type Database } from './client';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Два обновления сразу (перезапуск во время первого) идут по очереди: второе ждёт
 * и видит, что делать уже нечего. Блокировка и миграции — на одном соединении.
 */
export async function runMigrations(db: Database): Promise<void> {
  const client = await db.$client.connect();
  let failed: unknown;
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('migrations'))");
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client.query("SELECT pg_advisory_unlock(hashtext('migrations'))");
  } catch (error) {
    failed = error;
    throw error;
  } finally {
    // после ошибки соединение закрывается, и блокировка уходит вместе с ним
    client.release(failed !== undefined);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = createDb(url, { max: 1 });
  await runMigrations(db);
  await db.$client.end();
  console.warn('migrations applied');
}
