import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { createDb } from '../src/client';
import { runMigrations } from '../src/migrate';

it('два обновления базы сразу: второе ждёт первого, оба проходят', async () => {
  const container = await new PostgreSqlContainer('pgvector/pgvector:0.8.1-pg16').start();
  const dbs = [1, 2, 3].map(() => createDb(container.getConnectionUri(), { max: 1 }));
  try {
    await Promise.all(dbs.map(runMigrations));
    const { rows } = await dbs[0]!.execute<{ n: number; hashes: number }>(
      sql`SELECT count(*)::int AS n, count(DISTINCT hash)::int AS hashes FROM drizzle.__drizzle_migrations`,
    );
    expect(rows[0]!.n).toBeGreaterThan(10);
    expect(rows[0]!.hashes).toBe(rows[0]!.n);
    // блокировка снята: следующее обновление не зависает
    await runMigrations(dbs[1]!);
  } finally {
    await Promise.all(dbs.map((d) => d.$client.end()));
    await container.stop();
  }
});
