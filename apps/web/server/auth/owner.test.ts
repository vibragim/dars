import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../../test/db';
import { createEmailAuth, type EmailAuth } from './email-auth';
import { createOwnerLink } from './owner';
import { createSession, validateSession } from './session';

let db: Database;
let stop: () => Promise<void>;
let auth: EmailAuth;
let clock: Date;
const client = { ip: '203.0.113.9' };
const PASSWORD = 'Долгая-фраза-2026';
const email = 'lecturer@example.ru';

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  auth = createEmailAuth({
    db,
    mailer: { send: async () => {} },
    appUrl: 'https://example.test',
    secret: 'x'.repeat(32),
    brand: async () => ({ locale: 'ru', name: 'Проба', greeting: null }),
    verifyCaptcha: async () => true,
    registrationOpen: async () => true,
    now: () => clock,
  });
});
afterAll(async () => stop?.());
beforeEach(async () => {
  clock = new Date('2026-12-22T10:00:00Z');
  // Пользователей удалить нельзя: на них ссылается журнал, который только дополняется.
  await db.execute(sql`TRUNCATE auth_throttle, sessions, email_tokens, auth_identities CASCADE`);
  await db.update(schema.users).set({ deletedAt: clock });
});

const issue = (address = email) =>
  createOwnerLink({ db, appUrl: 'https://example.test', email: address, now: () => clock });
const tokenOf = (result: Awaited<ReturnType<typeof issue>>) => {
  if (!result.ok) throw new Error(result.error);
  return result.url.split('#')[1]!;
};
const teachers = () =>
  db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.role, 'teacher'), isNull(schema.users.deletedAt)));

describe('создание владельца сайта', () => {
  it('привязывает вход к преподавателю из начальных данных, пароль задаётся по ссылке', async () => {
    const [seeded] = await db.insert(schema.users).values({ role: 'teacher' }).returning();
    const token = tokenOf(await issue());
    expect(await teachers()).toHaveLength(1);
    expect(await auth.resetPassword(token, PASSWORD, client)).toEqual({ ok: true });
    expect(await auth.login({ email, password: PASSWORD }, client)).toMatchObject({
      ok: true,
      userId: seeded!.id,
    });
    expect(await auth.resetPassword(token, PASSWORD, client)).toMatchObject({ ok: false });
  });

  it('создаёт преподавателя, если его нет; параллельный запуск не создаёт второго', async () => {
    await Promise.all([issue(), issue()]);
    expect(await teachers()).toHaveLength(1);
  });

  it('повторная ссылка гасит прежнюю, через час ссылка не действует', async () => {
    const first = tokenOf(await issue());
    const second = tokenOf(await issue());
    expect(await auth.resetPassword(first, PASSWORD, client)).toMatchObject({ ok: false });
    clock = new Date(clock.getTime() + 3_600_001);
    expect(await auth.resetPassword(second, PASSWORD, client)).toMatchObject({ ok: false });
  });

  it('адрес, занятый без подтверждения, освобождается: чужой пароль и сессия не действуют', async () => {
    await auth.register({ email, password: 'Чужой-пароль-2026', locale: 'ru' }, client);
    // сеанс, открытый до того, как вход без подтверждения почты закрыли
    const [taken] = await db
      .select({ userId: schema.authIdentities.userId })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.subject, email));
    const stranger = await createSession(db, taken!.userId, clock);
    expect(await validateSession(db, stranger.token, clock)).not.toBeNull();
    const token = tokenOf(await issue());
    expect(await validateSession(db, stranger.token, clock)).toBeNull();
    expect(await auth.login({ email, password: 'Чужой-пароль-2026' }, client)).toMatchObject({
      ok: false,
    });
    await auth.resetPassword(token, PASSWORD, client);
    expect(await auth.login({ email, password: PASSWORD }, client)).toMatchObject({
      ok: true,
      userId: (await teachers())[0]!.id,
    });
  });

  it('не повышает подтверждённого слушателя и не меняет почту действующего владельца', async () => {
    await auth.register({ email: 'user@example.ru', password: PASSWORD, locale: 'ru' }, client);
    await db
      .update(schema.authIdentities)
      .set({ emailVerifiedAt: clock })
      .where(eq(schema.authIdentities.subject, 'user@example.ru'));
    expect(await issue('user@example.ru')).toEqual({ ok: false, error: 'email_taken' });
    await issue();
    expect(await issue('second@example.ru')).toEqual({ ok: false, error: 'owner_has_other_email' });
    expect(await teachers()).toHaveLength(1);
  });
});
