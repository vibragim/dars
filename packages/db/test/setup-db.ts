import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Database } from '../src/client';
import { runMigrations } from '../src/migrate';

/** Чистый Postgres 16 + pgvector в Docker с применёнными миграциями. */
export async function startTestDb(): Promise<{
  db: Database;
  stop: () => Promise<void>;
}> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'pgvector/pgvector:0.8.1-pg16',
  ).start();
  const db = createDb(container.getConnectionUri(), { max: 4 });
  await runMigrations(db);
  return {
    db,
    stop: async () => {
      await db.$client.end();
      await container.stop();
    },
  };
}
