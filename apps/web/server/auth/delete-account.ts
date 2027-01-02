import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { audit } from '../audit';
import { hmac } from '../crypto';
import { networkOf } from '../network';
import { authorLookup } from '../question-crypto';
import { verifyPassword } from './password';
import { beginLogin } from './throttle';

const s = schema;

/** Всё, что записано за слушателем. Полноту проверяет тест по внешним ключам базы. */
export const OWNED = [
  s.sessions,
  s.emailTokens,
  s.trustedDevices,
  s.staffMfa,
  s.userSettings,
  s.telegramLinks,
  s.telegramLinkNonces,
  s.playbackPositions,
  s.bookmarks,
  s.quizAttempts,
  s.collectionFollows,
  s.notificationSettings,
  s.pushSubscriptions,
  s.notificationJobs,
  s.reviewReminders,
  s.authIdentities,
] as const;

export type DeleteResult =
  | { ok: true }
  | { ok: false; error: 'staff_account' | 'wrong_password' | 'not_found' }
  | { ok: false; error: 'locked'; retryAfterSec: number };

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Стереть слушателя. accountKey — его ключ в счётчике неудачных входов, если есть почта. */
export async function eraseListener(
  tx: Tx,
  secret: string,
  { userId, accountKey, at }: { userId: string; accountKey?: string | undefined; at: Date },
): Promise<void> {
  await tx.update(s.users).set({ displayName: null, deletedAt: at }).where(eq(s.users.id, userId));
  for (const table of OWNED) await tx.delete(table).where(eq(table.userId, userId));
  if (accountKey) await tx.delete(s.authThrottle).where(eq(s.authThrottle.key, accountKey));

  const mine = eq(s.questions.authorLookup, authorLookup(secret, userId));
  const asked = await tx
    .select({ id: s.questions.id, answerId: s.questions.answerId, number: s.answers.number })
    .from(s.questions)
    .leftJoin(s.answers, eq(s.answers.id, s.questions.answerId))
    .where(mine);
  const all = asked.map((q) => q.id);
  const personal = asked.filter((q) => q.number === null);
  if (all.length > 0) {
    await tx
      .delete(s.questionNotifications)
      .where(inArray(s.questionNotifications.questionId, all));
    await tx.delete(s.questionAuthorLinks).where(inArray(s.questionAuthorLinks.questionId, all));
  }
  if (personal.length > 0) {
    await tx.delete(s.questions).where(
      inArray(
        s.questions.id,
        personal.map((q) => q.id),
      ),
    );
    const answers = personal.flatMap((q) => (q.answerId ? [q.answerId] : []));
    if (answers.length > 0) await tx.delete(s.answers).where(inArray(s.answers.id, answers));
  }
  await audit(tx, { action: 'auth.account_deleted', entity: 'user', entityId: userId });
}

/**
 * Слушатель удаляет свой аккаунт (152-ФЗ, отзыв согласия; ADR 0030). Строка users
 * остаётся пустой: на неё ссылается журнал, который нельзя менять. Почты, входов
 * и истории за ней нет, поэтому голоса в опросах и опубликованные вопросы больше
 * ни с кем не связаны. Неопубликованные вопросы удаляются вместе с ответами.
 */
export function createAccountDeletion(deps: { db: Database; secret: string; now?: () => Date }) {
  const { db, secret } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async remove(
      userId: string,
      password: string | undefined,
      client: { ip: string },
    ): Promise<DeleteResult> {
      const [user] = await db
        .select({ role: s.users.role })
        .from(s.users)
        .where(and(eq(s.users.id, userId), isNull(s.users.deletedAt)));
      if (!user) return { ok: false, error: 'not_found' };
      // за командой числятся публикации; её доступ снимает администратор
      if (user.role !== 'listener') return { ok: false, error: 'staff_account' };

      const [email] = await db
        .select({ hash: s.authIdentities.passwordHash, address: s.authIdentities.subject })
        .from(s.authIdentities)
        .where(and(eq(s.authIdentities.userId, userId), eq(s.authIdentities.provider, 'email')));
      const accountKey = email && hmac(secret, `email:${email.address}`);
      if (email?.hash && accountKey) {
        // те же паузы, что при входе: открытый чужой сеанс не даёт подбирать пароль
        const ipKey = hmac(secret, `ip:${networkOf(client.ip)}`);
        const attempt = await beginLogin(db, accountKey, ipKey, now());
        if (attempt.kind === 'locked') {
          return { ok: false, error: 'locked', retryAfterSec: attempt.retryAfterSec };
        }
        if (!password || !(await verifyPassword(email.hash, password))) {
          return { ok: false, error: 'wrong_password' };
        }
        await attempt.succeed();
      }

      await db.transaction((tx) => eraseListener(tx, secret, { userId, accountKey, at: now() }));
      return { ok: true };
    },
  };
}

export type AccountDeletion = ReturnType<typeof createAccountDeletion>;
