import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createOwnerLink } from './auth/owner';
import { hashPassword } from './auth/password';
import { createSession, validateSession } from './auth/session';
import { removeDemoAccess } from './go-live';

let db: Database;
let stop: () => Promise<void>;
const now = new Date();
const deps = () => ({ db, secret: 'g'.repeat(32), domain: 'demo' });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  // то же, что стоит на сервере показа: вход команды сразу считается подтверждённым кодом
  await db.execute(sql`
    CREATE FUNCTION demo_no_mfa() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN NEW.mfa_verified_at := now(); RETURN NEW; END $$`);
  await db.execute(sql`
    CREATE TRIGGER demo_no_mfa BEFORE INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION demo_no_mfa()`);
});
afterAll(async () => stop?.());

async function person(email: string, role: 'teacher' | 'editor' | 'listener'): Promise<string> {
  const [user] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  await db.insert(schema.authIdentities).values({
    userId: user!.id,
    provider: 'email',
    subject: email,
    email,
    passwordHash: await hashPassword('12345678'),
    emailVerifiedAt: new Date(),
  });
  return user!.id;
}

describe('сайт показа становится настоящим', () => {
  it('убирает временные входы и возвращает код из приложения, остальных не трогает', async () => {
    const teacher = await person('admin@demo', 'teacher');
    const student = await person('student@demo', 'listener');
    const editor = await person('helper@example.ru', 'editor');
    const reader = await person('admin@demo.example.ru', 'listener');
    const sessions = await Promise.all(
      [teacher, student, editor, reader].map((id) => createSession(db, id, now)),
    );
    expect((await validateSession(db, sessions[0]!.token, now))?.mfaSatisfied).toBe(true);

    expect(await removeDemoAccess(deps())).toEqual({
      mfaRestored: true,
      teachers: 1,
      listeners: 1,
    });

    const alive = await Promise.all(sessions.map((x) => validateSession(db, x.token, now)));
    expect(alive.map(Boolean)).toEqual([false, false, false, true]);
    const left = await db
      .select({ email: schema.authIdentities.subject })
      .from(schema.authIdentities);
    expect(left.map((x) => x.email).sort()).toEqual(['admin@demo.example.ru', 'helper@example.ru']);
    // новый вход команды снова требует код
    const again = await createSession(db, editor, now);
    expect((await validateSession(db, again.token, now))?.mfaSatisfied).toBe(false);
    const { rows } = await db.execute(sql`SELECT 1 FROM pg_proc WHERE proname = 'demo_no_mfa'`);
    expect(rows).toHaveLength(0);

    // преподаватель — та же запись: его материалы остаются за ним
    const link = await createOwnerLink({ db, appUrl: 'https://x.ru', email: 'imam@example.ru' });
    expect(link.ok).toBe(true);
    const [owner] = await db
      .select({ userId: schema.authIdentities.userId })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.subject, 'imam@example.ru'));
    expect(owner?.userId).toBe(teacher);
  });

  it('повторный запуск не трогает уже настоящий вход преподавателя', async () => {
    expect(await removeDemoAccess(deps())).toEqual({
      mfaRestored: false,
      teachers: 0,
      listeners: 0,
    });
    expect(
      await db.$count(schema.authIdentities, eq(schema.authIdentities.subject, 'imam@example.ru')),
    ).toBe(1);
  });

  it('не принимает домен, который захватил бы чужие адреса', async () => {
    for (const domain of ['', '%', 'mail.ru', 'a_b']) {
      await expect(removeDemoAccess({ ...deps(), domain })).rejects.toThrow('bad demo domain');
    }
  });
});
