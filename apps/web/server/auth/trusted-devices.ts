import { and, desc, eq, gt, ne } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { audit } from '../audit';
import { randomToken, sha256 } from '../crypto';

const { sessions, trustedDevices } = schema;

export const DEVICE_TTL_MS = 30 * 24 * 3_600_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * «Не спрашивать код на этом устройстве 30 дней». Токен лежит в cookie, в базе —
 * только его хэш. Он заменяет код приложения, но не пароль, и действует лишь
 * для того человека, который его попросил.
 */
export function createTrustedDevices(deps: { db: Database; now?: () => Date }) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  return {
    async remember(userId: string, label: string): Promise<{ token: string; expiresAt: Date }> {
      const token = randomToken();
      const at = now();
      const expiresAt = new Date(at.getTime() + DEVICE_TTL_MS);
      await db.transaction(async (tx) => {
        await tx.insert(trustedDevices).values({
          id: sha256(token),
          userId,
          label: label.slice(0, 100),
          createdAt: at,
          lastUsedAt: at,
          expiresAt,
        });
        await audit(tx, {
          actorId: userId,
          action: 'auth.device_trusted',
          entity: 'user',
          entityId: userId,
        });
      });
      return { token, expiresAt };
    },

    /** После пароля: знакомое устройство — сеанс сразу подтверждён. Срок не продлевается. */
    async confirm(
      user: { userId: string; sessionToken: string },
      deviceToken: string | undefined,
    ): Promise<boolean> {
      if (!deviceToken || !TOKEN.test(deviceToken)) return false;
      const at = now();
      return db.transaction(async (tx) => {
        const [device] = await tx
          .update(trustedDevices)
          .set({ lastUsedAt: at })
          .where(
            and(
              eq(trustedDevices.id, sha256(deviceToken)),
              eq(trustedDevices.userId, user.userId),
              gt(trustedDevices.expiresAt, at),
            ),
          )
          .returning({ id: trustedDevices.id });
        if (!device) return false;
        await tx
          .update(sessions)
          .set({ mfaVerifiedAt: at })
          .where(and(eq(sessions.id, sha256(user.sessionToken)), eq(sessions.userId, user.userId)));
        return true;
      });
    },

    async list(userId: string): Promise<Array<{ label: string; lastUsedAt: Date }>> {
      return db
        .select({ label: trustedDevices.label, lastUsedAt: trustedDevices.lastUsedAt })
        .from(trustedDevices)
        .where(and(eq(trustedDevices.userId, userId), gt(trustedDevices.expiresAt, now())))
        .orderBy(desc(trustedDevices.lastUsedAt));
    },

    /**
     * Забыть все устройства: потерян телефон или чужой компьютер. Уже открытые на
     * них сеансы тоже снова просят код; остаётся только тот, из которого нажали.
     */
    async forgetAll(userId: string, currentSessionId: string): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
        await tx
          .update(sessions)
          .set({ mfaVerifiedAt: null })
          .where(and(eq(sessions.userId, userId), ne(sessions.id, currentSessionId)));
        await audit(tx, {
          actorId: userId,
          action: 'auth.devices_forgotten',
          entity: 'user',
          entityId: userId,
        });
      });
    },
  };
}

export type TrustedDevices = ReturnType<typeof createTrustedDevices>;
