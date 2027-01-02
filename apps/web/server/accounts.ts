import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { schema, type Database } from '@it/db';

const { users, authIdentities } = schema;

/** Аккаунт действует: не заблокирован и не удалён. */
export async function isActiveUser(db: Pick<Database, 'select'>, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.status, 'active'), isNull(users.deletedAt)))
    .limit(1);
  return Boolean(row);
}

/** У действующего аккаунта есть подтверждённая почта (ТЗ: без неё нет вопросов и тестов). */
export async function hasVerifiedEmail(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: authIdentities.id })
    .from(authIdentities)
    .innerJoin(users, eq(users.id, authIdentities.userId))
    .where(
      and(
        eq(authIdentities.userId, userId),
        isNotNull(authIdentities.email),
        isNotNull(authIdentities.emailVerifiedAt),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}
