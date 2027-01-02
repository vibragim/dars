import { eq, getTableName, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../../test/db';
import { authorLookup } from '../question-crypto';
import { createAccountDeletion, OWNED, type AccountDeletion } from './delete-account';
import { hashPassword } from './password';
import { createSession, validateSession } from './session';

const SECRET = 'd'.repeat(32);
const PASSWORD = 'Салам-алейкум-2026';
const client = { ip: '203.0.113.9' };
let db: Database;
let stop: () => Promise<void>;
let deletion: AccountDeletion;
let hash: string;
const clock = new Date('2027-01-02T10:00:00Z');

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  deletion = createAccountDeletion({ db, secret: SECRET, now: () => clock });
  hash = await hashPassword(PASSWORD);
});
afterAll(async () => stop?.());
beforeEach(async () => db.execute(sql`TRUNCATE auth_throttle`));

async function account(
  email: string | null,
  role: 'listener' | 'teacher' = 'listener',
): Promise<string> {
  const [user] = await db
    .insert(schema.users)
    .values({ role, displayName: 'Имя' })
    .returning({ id: schema.users.id });
  await db
    .insert(schema.authIdentities)
    .values(
      email
        ? { userId: user!.id, provider: 'email', subject: email, email, passwordHash: hash }
        : { userId: user!.id, provider: 'vk', subject: `vk-${user!.id}`, email: 'vk@example.ru' },
    );
  return user!.id;
}

describe('удаление аккаунта', () => {
  it('знает все таблицы, где записано личное: новая таблица не останется забытой', async () => {
    const { rows } = await db.execute<{ name: string }>(sql`
      SELECT DISTINCT conrelid::regclass::text AS name FROM pg_constraint
       WHERE contype = 'f' AND confrelid = 'users'::regclass AND confdeltype = 'c'`);
    expect(OWNED.map((t) => getTableName(t)).sort()).toEqual(rows.map((r) => r.name).sort());
  });

  it('стирает почту, вход и настройки; строка users остаётся пустой; адрес свободен', async () => {
    const id = await account('gone@example.ru');
    const other = await account('stays@example.ru');
    const { token } = await createSession(db, id, clock);
    await db.insert(schema.userSettings).values([{ userId: id }, { userId: other }]);
    expect(await deletion.remove(id, PASSWORD, client)).toEqual({ ok: true });
    expect(await validateSession(db, token, clock)).toBeNull();
    for (const table of OWNED) {
      expect(await db.$count(table, eq(table.userId, id)), getTableName(table)).toBe(0);
    }
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, id));
    expect(row).toMatchObject({ displayName: null, deletedAt: clock });
    expect(await db.$count(schema.userSettings, eq(schema.userSettings.userId, other))).toBe(1);
    await account('gone@example.ru'); // тот же адрес можно зарегистрировать заново
    expect(await deletion.remove(id, PASSWORD, client)).toEqual({ ok: false, error: 'not_found' });
  });

  it('с неверным паролем и без пароля ничего не удаляет, после пяти попыток — пауза', async () => {
    const id = await account('guess@example.ru');
    for (const attempt of [undefined, 'a', 'b', 'c', 'd']) {
      expect(await deletion.remove(id, attempt, client)).toEqual({
        ok: false,
        error: 'wrong_password',
      });
    }
    expect(await deletion.remove(id, PASSWORD, client)).toMatchObject({
      ok: false,
      error: 'locked',
    });
    expect(await db.$count(schema.authIdentities, eq(schema.authIdentities.userId, id))).toBe(1);
  });

  it('вход только через VK ID: пароля нет, достаточно подтверждения', async () => {
    const id = await account(null);
    expect(await deletion.remove(id, undefined, client)).toEqual({ ok: true });
    expect(await db.$count(schema.authIdentities, eq(schema.authIdentities.userId, id))).toBe(0);
  });

  it('аккаунт команды так не удалить', async () => {
    const id = await account('teacher@example.ru', 'teacher');
    expect(await deletion.remove(id, PASSWORD, client)).toEqual({
      ok: false,
      error: 'staff_account',
    });
  });

  it('вопросы: неопубликованные стираются с ответами, опубликованные и чужие остаются', async () => {
    const teacher = await account('answers@example.ru', 'teacher');
    const me = await account('asks@example.ru');
    const other = await account('asks-too@example.ru');
    const answer = async (isPublic: boolean) => {
      const [row] = await db
        .insert(schema.answers)
        .values({
          visibility: isPublic ? 'public' : 'private',
          questionText: 'Вопрос для читателей',
          body: 'Ответ преподавателя',
          verifiedBy: teacher,
          verifiedAt: clock,
        })
        .returning({ id: schema.answers.id });
      return row!.id;
    };
    const ask = async (userId: string, answerId: string | null) => {
      const [row] = await db
        .insert(schema.questions)
        .values({
          body: 'Длинный текст вопроса к преподавателю',
          authorLookup: authorLookup(SECRET, userId),
          ...(answerId ? { answerId, status: 'answered' as const } : {}),
        })
        .returning({ id: schema.questions.id });
      await db.insert(schema.questionAuthorLinks).values({
        questionId: row!.id,
        sealed: `q1.${'a'.repeat(43)}.${'b'.repeat(16)}.${'c'.repeat(22)}.${'d'.repeat(20)}`,
      });
      return row!.id;
    };
    const [open, secret] = [await answer(true), await answer(false)];
    await ask(me, null);
    await ask(me, secret);
    const published = await ask(me, open);
    const foreign = await ask(other, null);

    expect(await deletion.remove(me, PASSWORD, client)).toEqual({ ok: true });
    const left = await db.select({ id: schema.questions.id }).from(schema.questions);
    expect(left.map((q) => q.id).sort()).toEqual([published, foreign].sort());
    const answers = await db.select({ id: schema.answers.id }).from(schema.answers);
    expect(answers).toEqual([{ id: open }]);
    const links = await db
      .select({ id: schema.questionAuthorLinks.questionId })
      .from(schema.questionAuthorLinks);
    expect(links).toEqual([{ id: foreign }]); // с опубликованным вопросом связи больше нет
  });
});
