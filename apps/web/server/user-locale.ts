import { and, eq, ne } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { Locale } from '@it/shared';

/** Язык, который человек выбрал на сайте: на нём ему приходят письма и push. */
export async function saveUserLocale(db: Database, userId: string, locale: Locale): Promise<void> {
  const { users } = schema;
  await db
    .update(users)
    .set({ locale })
    .where(and(eq(users.id, userId), ne(users.locale, locale)));
}
