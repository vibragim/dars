import { createServer, type Server, type Socket } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Database } from '../src/client';
import { authIdentities, users } from '../src/schema';
import { startTestDb } from './setup-db';

describe('ошибка запроса', () => {
  let db: Database;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
  });
  afterAll(async () => stop?.());

  it('не несёт в журнал ни почты, ни хэша пароля', async () => {
    const [user] = await db.insert(users).values({}).returning({ id: users.id });
    const identity = {
      userId: user!.id,
      provider: 'email' as const,
      subject: 'tajna@example.ru',
      email: 'tajna@example.ru',
      passwordHash: 'argon-hash-tajna',
    };
    await db.insert(authIdentities).values(identity);
    const error = await db
      .insert(authIdentities)
      .values(identity)
      .then(
        () => null,
        (e: Error) => e,
      );
    const cause = error?.cause as Error & { code?: string; constraint?: string };
    expect(cause.code).toBe('23505');
    expect(cause.constraint).toMatch(/^auth_identities_/);
    const { inspect } = await import('node:util');
    const logged = inspect(error, { depth: 10, showHidden: true });
    expect(logged).toContain('auth_identities');
    expect(logged).not.toMatch(/tajna/);
    // и в транзакции
    const inside = await db
      .transaction((tx) => tx.select().from(users).where(eq(users.id, 'не-идентификатор-tajna')))
      .catch((e: Error) => e);
    expect(inside).toBeInstanceOf(Error);
    expect((inside as Error).message).not.toMatch(/tajna/);
  });
});

describe('база зависла', () => {
  let server: Server;
  const sockets: Socket[] = [];
  let port: number;
  beforeAll(async () => {
    // принимает соединение и молчит, как остановленный Postgres
    server = createServer((s) => {
      sockets.push(s);
      s.on('error', () => undefined);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });

  it('первый запрос ждёт свой срок, следующие отвечают сразу', async () => {
    const db = createDb(`postgres://x:x@127.0.0.1:${port}/x`, {
      page: true,
      connectTimeoutMs: 300,
    });
    const time = async () => {
      const from = Date.now();
      await expect(db.execute(sql`SELECT 1`)).rejects.toThrow();
      return Date.now() - from;
    };
    expect(await time()).toBeGreaterThan(250);
    for (let i = 0; i < 5; i++) expect(await time()).toBeLessThan(100);
    await expect(db.transaction(async () => 1)).rejects.toThrow('database: not answering');
    await db.$client.end();
  });

  it('обычная ошибка соединения остальных не закрывает', async () => {
    const db = createDb('postgres://x:x@127.0.0.1:1/x', { page: true });
    for (let i = 0; i < 2; i++) {
      const error = (await db.execute(sql`SELECT 1`).catch((e: Error) => e)) as Error;
      expect(String(error.cause)).toMatch(/ECONNREFUSED/);
    }
    await db.$client.end();
  });
});
