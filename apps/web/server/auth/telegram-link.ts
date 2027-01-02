import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { audit } from '../audit';
import { randomToken, sha256 } from '../crypto';

const { telegramLinkNonces, telegramLinks } = schema;

const NONCE_TTL_MS = 10 * 60_000;

/**
 * Привязка Telegram только для уведомлений (это не способ входа).
 * Сайт выдаёт одноразовый nonce → ссылка t.me/<bot>?start=<nonce> →
 * бот вызывает consume() с Telegram ID отправителя.
 */
export function createTelegramLink(deps: { db: Database; botUsername: string; now?: () => Date }) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async createLink(userId: string): Promise<{ url: string; expiresAt: Date }> {
      // Telegram принимает в start только [A-Za-z0-9_-] до 64 символов.
      const nonce = randomToken(24);
      const expiresAt = new Date(now().getTime() + NONCE_TTL_MS);
      await db.insert(telegramLinkNonces).values({ nonceHash: sha256(nonce), userId, expiresAt });
      return { url: `https://t.me/${deps.botUsername}?start=${nonce}`, expiresAt };
    },

    /** Вызывается ботом. true — Telegram привязан к аккаунту. */
    async consume(nonce: string, telegramUserId: number): Promise<boolean> {
      if (
        !/^[A-Za-z0-9_-]{32}$/.test(nonce) ||
        !Number.isSafeInteger(telegramUserId) ||
        telegramUserId <= 0
      ) {
        return false;
      }
      const [row] = await db
        .update(telegramLinkNonces)
        .set({ usedAt: now() })
        .where(
          and(
            eq(telegramLinkNonces.nonceHash, sha256(nonce)),
            isNull(telegramLinkNonces.usedAt),
            gt(telegramLinkNonces.expiresAt, now()),
          ),
        )
        .returning({ userId: telegramLinkNonces.userId });
      if (!row) return false;
      await db.transaction(async (tx) => {
        // Один Telegram — один аккаунт: старая привязка этого Telegram снимается.
        await tx.delete(telegramLinks).where(eq(telegramLinks.telegramUserId, telegramUserId));
        await tx
          .insert(telegramLinks)
          .values({ userId: row.userId, telegramUserId, linkedAt: now() })
          .onConflictDoUpdate({
            target: telegramLinks.userId,
            set: { telegramUserId, linkedAt: now() },
          });
        await audit(tx, {
          actorId: row.userId,
          action: 'telegram.linked',
          entity: 'user',
          entityId: row.userId,
        });
      });
      return true;
    },

    /** Отвязать из профиля (userId) или командой /stop в боте (telegramUserId). */
    async unlink(by: { userId: string } | { telegramUserId: number }): Promise<void> {
      const where =
        'userId' in by
          ? eq(telegramLinks.userId, by.userId)
          : eq(telegramLinks.telegramUserId, by.telegramUserId);
      await db.delete(telegramLinks).where(where);
    },

    async isLinked(userId: string): Promise<boolean> {
      const [row] = await db
        .select({ u: telegramLinks.userId })
        .from(telegramLinks)
        .where(eq(telegramLinks.userId, userId));
      return Boolean(row);
    },
  };
}
