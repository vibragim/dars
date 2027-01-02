import { and, desc, eq, gt, isNull, lt, ne } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { isRole, requiresMfa, type Role } from '@it/shared';
import { audit } from '../audit';
import { randomToken, sha256 } from '../crypto';

const { sessions, users } = schema;

export const SESSION_TTL_MS = 30 * 24 * 3_600_000;
/** Срок продлевается не чаще раза в сутки, чтобы не писать в БД на каждый запрос. */
const SESSION_REFRESH_MS = 24 * 3_600_000;

export type SessionUser = {
  sessionId: string;
  userId: string;
  role: Role;
  /** Для команды права действуют только после TOTP. */
  mfaSatisfied: boolean;
  expiresAt: Date;
};

export async function createSession(
  db: Pick<Database, 'insert'>,
  userId: string,
  now: Date,
  options: { mfaVerified?: boolean; device?: string | undefined } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    id: sha256(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt,
    mfaVerifiedAt: options.mfaVerified ? now : null,
    label: options.device?.slice(0, 100) ?? null,
  });
  return { token, expiresAt };
}

export async function validateSession(
  db: Database,
  token: string,
  now: Date,
): Promise<SessionUser | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const id = sha256(token);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      userId: sessions.userId,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      mfaVerifiedAt: sessions.mfaVerifiedAt,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, id),
        gt(sessions.expiresAt, now),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
      ),
    );
  if (!row || !isRole(row.role)) return null;

  let expiresAt = row.expiresAt;
  if (now.getTime() - row.lastSeenAt.getTime() > SESSION_REFRESH_MS) {
    expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db.update(sessions).set({ lastSeenAt: now, expiresAt }).where(eq(sessions.id, id));
  }
  return {
    sessionId: row.sessionId,
    userId: row.userId,
    role: row.role,
    mfaSatisfied: !requiresMfa(row.role) || row.mfaVerifiedAt !== null,
    expiresAt,
  };
}

export async function deleteSession(db: Database, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sha256(token)));
}

/** Завершить все сессии пользователя (сброс пароля, смена роли, блокировка). */
export async function deleteUserSessions(
  db: Pick<Database, 'delete'>,
  userId: string,
): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Где открыт аккаунт: свежие сверху, нынешнее устройство первым. */
export async function listSessions(
  db: Database,
  user: Pick<SessionUser, 'userId' | 'sessionId'>,
  now: Date,
): Promise<Array<{ id: string; label: string | null; lastSeenAt: Date; current: boolean }>> {
  const rows = await db
    .select({ id: sessions.id, label: sessions.label, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .where(and(eq(sessions.userId, user.userId), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.lastSeenAt));
  return rows
    .map((row) => ({ ...row, current: row.id === user.sessionId }))
    .sort((a, b) => Number(b.current) - Number(a.current));
}

/**
 * Выйти на другом устройстве (id) или на всех других (null). Свой нынешний сеанс так
 * не завершить: для него есть «Выйти». Чужой id просто не найдётся.
 */
export async function endOtherSessions(
  db: Database,
  user: Pick<SessionUser, 'userId' | 'sessionId'>,
  id: string | null,
): Promise<number> {
  return db.transaction(async (tx) => {
    const ended = await tx
      .delete(sessions)
      .where(
        and(
          eq(sessions.userId, user.userId),
          ne(sessions.id, user.sessionId),
          ...(id === null ? [] : [eq(sessions.id, id)]),
        ),
      )
      .returning({ id: sessions.id });
    if (ended.length > 0) {
      await audit(tx, {
        actorId: user.userId,
        action: 'auth.sessions_ended',
        entity: 'user',
        entityId: user.userId,
      });
    }
    return ended.length;
  });
}

export async function purgeExpiredSessions(db: Database, now: Date): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
}
