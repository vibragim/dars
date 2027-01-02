import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { saveUserLocale } from './user-locale';

let db: Database;
let stop: () => Promise<void>;
beforeAll(async () => {
  ({ db, stop } = await startTestDb());
});
afterAll(async () => stop?.());

it('язык меняется только у этого человека', async () => {
  const [me, other] = await db
    .insert(schema.users)
    .values([{ role: 'listener' }, { role: 'listener' }])
    .returning();
  await saveUserLocale(db, me!.id, 'ar');
  const locale = async (id: string) =>
    (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0]!.locale;
  expect(await locale(me!.id)).toBe('ar');
  expect(await locale(other!.id)).toBe('ru');
});
