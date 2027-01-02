import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '@it/db';
import { parseSiteSettings, schema } from '@it/db';
import { audit } from '../audit';
import { randomToken, sha256 } from '../crypto';
import { hashPassword } from './password';
import { deleteUserSessions } from './session';

const { authIdentities, emailTokens, siteSettings, users } = schema;

export const OWNER_LINK_TTL_MS = 3_600_000;

export type OwnerResult =
  | { ok: true; url: string; expiresAt: Date }
  | { ok: false; error: 'email_taken' | 'owner_has_other_email' };

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

async function releaseUnverified(tx: Tx, userId: string, now: Date): Promise<void> {
  await tx
    .delete(authIdentities)
    .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'email')));
  await tx.delete(emailTokens).where(eq(emailTokens.userId, userId));
  await deleteUserSessions(tx, userId);
  const [other] = await tx
    .select({ id: authIdentities.id })
    .from(authIdentities)
    .where(eq(authIdentities.userId, userId))
    .limit(1);
  if (!other) await tx.update(users).set({ deletedAt: now }).where(eq(users.id, userId));
  await audit(tx, { action: 'auth.unverified_email_released', entity: 'user', entityId: userId });
}

/**
 * Выдать преподавателю вход: привязать email к его учётной записи и вернуть
 * одноразовую ссылку, по которой он сам задаёт пароль. Пароль не вводится в
 * командной строке и не попадает в историю команд. Повторный запуск с тем же
 * адресом выдаёт новую ссылку, прежние гаснут.
 */
export async function createOwnerLink(deps: {
  db: Database;
  appUrl: string;
  email: string;
  now?: () => Date;
}): Promise<OwnerResult> {
  const { db, email } = deps;
  const now = deps.now?.() ?? new Date();
  // До перехода по ссылке войти нельзя: пароль случайный и никому не известен.
  const unusableHash = await hashPassword(randomToken());
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + OWNER_LINK_TTL_MS);

  return db.transaction(async (tx): Promise<OwnerResult> => {
    // Два одновременных запуска не должны создать двух владельцев.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('owner:create'))`);

    const [taken] = await tx
      .select({
        userId: authIdentities.userId,
        role: users.role,
        deletedAt: users.deletedAt,
        verifiedAt: authIdentities.emailVerifiedAt,
      })
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(and(eq(authIdentities.provider, 'email'), eq(authIdentities.subject, email)));
    // Адрес без подтверждения мог вписать кто угодно: освобождаем его, иначе
    // посторонний помешал бы преподавателю войти. Подтверждённый не трогаем.
    const releasable = taken?.role === 'listener' && !taken.verifiedAt;
    if (taken && !releasable && (taken.role !== 'teacher' || taken.deletedAt))
      return { ok: false, error: 'email_taken' };
    if (taken && releasable) await releaseUnverified(tx, taken.userId, now);

    let userId = releasable ? undefined : taken?.userId;
    if (!userId) {
      const [teacher] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'teacher'), isNull(users.deletedAt)))
        .orderBy(asc(users.createdAt), asc(users.id))
        .limit(1);
      if (teacher) {
        const [other] = await tx
          .select({ id: authIdentities.id })
          .from(authIdentities)
          .where(and(eq(authIdentities.userId, teacher.id), eq(authIdentities.provider, 'email')));
        if (other) return { ok: false, error: 'owner_has_other_email' };
        userId = teacher.id;
      } else {
        const settings = parseSiteSettings(await tx.select().from(siteSettings));
        const [created] = await tx
          .insert(users)
          .values({ role: 'teacher', locale: settings['site.locales'].default })
          .returning({ id: users.id });
        if (!created) throw new Error('user insert failed');
        userId = created.id;
      }
      await tx.insert(authIdentities).values({
        userId,
        provider: 'email',
        subject: email,
        email,
        passwordHash: unusableHash,
      });
    }

    await tx
      .update(emailTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailTokens.userId, userId),
          eq(emailTokens.purpose, 'reset'),
          isNull(emailTokens.usedAt),
        ),
      );
    await tx
      .insert(emailTokens)
      .values({ userId, purpose: 'reset', tokenHash: sha256(token), expiresAt });
    await audit(tx, { action: 'auth.owner_link_issued', entity: 'user', entityId: userId });
    return { ok: true, url: `${deps.appUrl}/auth/reset#${token}`, expiresAt };
  });
}
