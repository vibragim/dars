import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Database } from '@it/db';
import { runMigrations } from '@it/db/migrate';

/** Чистый Postgres 16 в Docker с миграциями для интеграционных тестов. */
export async function startTestDb(): Promise<{
  db: Database;
  /** Адрес базы — для второго пула со своими настройками соединения. */
  url: string;
  stop: () => Promise<void>;
}> {
  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.1-pg16').start();
  const url = container.getConnectionUri();
  const db = createDb(url, { max: 4 });
  await runMigrations(db);
  return {
    db,
    url,
    stop: async () => {
      await db.$client.end();
      await container.stop();
    },
  };
}
