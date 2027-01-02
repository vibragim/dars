import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { Secret, TOTP } from 'otpauth';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { requiresMfa, type Role } from '@it/shared';
import { audit } from '../audit';
import { decrypt, deriveKey, encrypt, recoveryCode, sha256 } from '../crypto';
import { deleteUserSessions } from './session';
import { beginLogin } from './throttle';

const { authIdentities, sessions, staffMfa, trustedDevices } = schema;

const PERIOD_SEC = 30;
const RECOVERY_CODES = 10;
/** Дефисы, пробелы и регистр при вводе кода восстановления не важны. */
const plainCode = (code: string) => code.replace(/[^0-9a-z]/gi, '').toUpperCase();

/**
 * TOTP для команды (RFC 6238, 6 цифр, 30 с, окно ±1 шаг). Секрет хранится
 * зашифрованным; повторное использование кода блокируется по номеру шага.
 * Коды восстановления одноразовые, в БД только их SHA-256.
 */
export function createMfa(deps: {
  db: Database;
  secret: string;
  /** Название сайта в приложении-аутентификаторе. */
  issuer: () => Promise<string>;
  now?: () => Date;
}) {
  const { db } = deps;
  const key = deriveKey(deps.secret, 'totp');
  const now = deps.now ?? (() => new Date());
  const throttleKey = (userId: string) => `mfa:${userId}`;

  const totpFor = (secretBase32: string, label: string, issuer = '') =>
    new TOTP({
      issuer,
      label,
      algorithm: 'SHA1',
      digits: 6,
      period: PERIOD_SEC,
      secret: Secret.fromBase32(secretBase32),
    });

  async function loadRecord(userId: string) {
    const [row] = await db.select().from(staffMfa).where(eq(staffMfa.userId, userId));
    return row;
  }

  /** Проверяет код и возвращает номер шага или null. Запрещает повтор шага. */
  function matchStep(
    secretBase32: string,
    code: string,
    lastUsedStep: number | null,
  ): number | null {
    if (!/^\d{6}$/.test(code)) return null;
    const timestamp = now().getTime();
    const delta = totpFor(secretBase32, 'x').validate({ token: code, timestamp, window: 1 });
    if (delta === null) return null;
    const step = Math.floor(timestamp / 1000 / PERIOD_SEC) + delta;
    if (lastUsedStep !== null && step <= lastUsedStep) return null;
    return step;
  }

  async function markSession(sessionId: string) {
    await db.update(sessions).set({ mfaVerifiedAt: now() }).where(eq(sessions.id, sessionId));
  }

  function newCodes() {
    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => recoveryCode());
    return { recoveryCodes, recoveryCodeHashes: recoveryCodes.map((c) => sha256(plainCode(c))) };
  }

  const mfa = {
    /** Начать настройку: новый секрет (ещё не включён). Возвращает otpauth:// для QR-кода. */
    async beginSetup(user: {
      userId: string;
      role: Role;
    }): Promise<{ otpauthUri: string } | { error: 'not_staff' | 'already_enabled' }> {
      if (!requiresMfa(user.role)) return { error: 'not_staff' };
      const existing = await loadRecord(user.userId);
      if (existing?.enabledAt) return { error: 'already_enabled' };
      // Двоеточие в otpauth:// отделяет издателя от аккаунта.
      const issuer = (await deps.issuer()).replaceAll(':', ' ');
      const secretBase32 = new Secret({ size: 20 }).base32;
      const totpSecretEnc = encrypt(key, secretBase32);
      const saved = await db
        .insert(staffMfa)
        .values({ userId: user.userId, totpSecretEnc })
        .onConflictDoUpdate({
          target: staffMfa.userId,
          set: { totpSecretEnc, lastUsedStep: null },
          // включили в соседней вкладке, пока здесь готовили ключ: не выключаем
          setWhere: isNull(staffMfa.enabledAt),
        })
        .returning({ userId: staffMfa.userId });
      if (saved.length === 0) return { error: 'already_enabled' };
      // почта в подписи: в приложении видно, от какого входа этот код
      const [identity] = await db
        .select({ email: authIdentities.email })
        .from(authIdentities)
        .where(and(eq(authIdentities.userId, user.userId), eq(authIdentities.provider, 'email')));
      const label = identity?.email?.replaceAll(':', ' ') ?? 'team';
      return { otpauthUri: totpFor(secretBase32, label, issuer).toString() };
    },

    /** Подтвердить настройку первым кодом: включает TOTP и выдаёт коды восстановления (показываются один раз). */
    async enable(
      user: { userId: string; sessionId: string },
      code: string,
    ): Promise<
      { recoveryCodes: string[] } | { error: 'invalid_code' | 'not_started' | 'already_enabled' }
    > {
      const record = await loadRecord(user.userId);
      if (!record) return { error: 'not_started' };
      // ответ прошлого запроса мог не дойти: коды тогда выдаёт renewRecoveryCodes
      if (record.enabledAt) return { error: 'already_enabled' };
      const step = matchStep(decrypt(key, record.totpSecretEnc), code, record.lastUsedStep);
      if (step === null) return { error: 'invalid_code' };
      const { recoveryCodes, recoveryCodeHashes } = newCodes();
      const enabled = await db
        .update(staffMfa)
        .set({ enabledAt: now(), lastUsedStep: step, recoveryCodeHashes })
        .where(
          and(
            eq(staffMfa.userId, user.userId),
            isNull(staffMfa.enabledAt),
            // ключ не сменили в соседней вкладке: включается тот, от которого код
            eq(staffMfa.totpSecretEnc, record.totpSecretEnc),
          ),
        )
        .returning({ userId: staffMfa.userId });
      if (enabled.length === 0) {
        const current = await loadRecord(user.userId);
        return { error: current?.enabledAt ? 'already_enabled' : 'not_started' };
      }
      await markSession(user.sessionId);
      await audit(db, {
        actorId: user.userId,
        action: 'auth.mfa_enabled',
        entity: 'user',
        entityId: user.userId,
      });
      return { recoveryCodes };
    },

    /** Ввод кода после входа. Ограничение попыток — как у пароля. */
    async verify(
      user: { userId: string; sessionId: string },
      input: { code?: string | undefined; recoveryCode?: string | undefined },
    ): Promise<{ ok: true } | { ok: false; error: 'invalid_code' | 'not_enabled' | 'locked' }> {
      const limit = throttleKey(user.userId);
      const record = await loadRecord(user.userId);
      if (!record?.enabledAt) return { ok: false, error: 'not_enabled' };
      // попытка занята до проверки: пачка одновременных кодов предел не обойдёт
      const attempt = await beginLogin(db, limit, limit, now());
      if (attempt.kind === 'locked') return { ok: false, error: 'locked' };

      if (input.code) {
        const step = matchStep(decrypt(key, record.totpSecretEnc), input.code, record.lastUsedStep);
        if (step !== null) {
          // Условие по last_used_step защищает от гонки двух одинаковых кодов.
          const updated = await db
            .update(staffMfa)
            .set({ lastUsedStep: step })
            .where(
              and(
                eq(staffMfa.userId, user.userId),
                record.lastUsedStep === null
                  ? isNotNull(staffMfa.enabledAt)
                  : eq(staffMfa.lastUsedStep, record.lastUsedStep),
              ),
            )
            .returning({ userId: staffMfa.userId });
          if (updated.length === 1) {
            await attempt.succeed();
            await markSession(user.sessionId);
            return { ok: true };
          }
        }
      } else if (input.recoveryCode) {
        // коды, выданные до 24.12.2026, — другого вида и с учётом регистра
        const candidates = [plainCode(input.recoveryCode), input.recoveryCode.trim()].map(sha256);
        const hash = candidates.find((h) => record.recoveryCodeHashes.includes(h));
        // Код гасит сам запрос: из одновременных попыток с ним пройдёт одна.
        const spent = hash
          ? await db
              .update(staffMfa)
              .set({
                recoveryCodeHashes: sql`array_remove(${staffMfa.recoveryCodeHashes}, ${hash})`,
              })
              .where(
                and(
                  eq(staffMfa.userId, user.userId),
                  sql`${hash} = ANY(${staffMfa.recoveryCodeHashes})`,
                ),
              )
              .returning({ userId: staffMfa.userId })
          : [];
        if (spent.length === 1) {
          await attempt.succeed();
          await markSession(user.sessionId);
          await audit(db, {
            actorId: user.userId,
            action: 'auth.mfa_recovery_used',
            entity: 'user',
            entityId: user.userId,
          });
          return { ok: true };
        }
      }
      await audit(db, {
        actorId: user.userId,
        action: 'auth.mfa_failed',
        entity: 'user',
        entityId: user.userId,
      });
      return { ok: false, error: 'invalid_code' };
    },

    /**
     * Новые коды восстановления взамен прежних: их потеряли, истратили или ответ
     * при включении не дошёл. Нужен свежий код приложения, одного сеанса мало.
     */
    async renewRecoveryCodes(
      user: { userId: string; sessionId: string },
      code: string,
    ): Promise<{ recoveryCodes: string[] } | { error: 'invalid_code' | 'not_enabled' | 'locked' }> {
      const checked = await mfa.verify(user, { code });
      if (!checked.ok) return { error: checked.error };
      const { recoveryCodes, recoveryCodeHashes } = newCodes();
      await db.update(staffMfa).set({ recoveryCodeHashes }).where(eq(staffMfa.userId, user.userId));
      await audit(db, {
        actorId: user.userId,
        action: 'auth.mfa_codes_renewed',
        entity: 'user',
        entityId: user.userId,
      });
      return { recoveryCodes };
    },

    async isEnabled(userId: string): Promise<boolean> {
      const [row] = await db
        .select({ enabledAt: staffMfa.enabledAt })
        .from(staffMfa)
        .where(eq(staffMfa.userId, userId));
      return Boolean(row?.enabledAt);
    },
  };
  return mfa;
}

/**
 * Выключить защиту человеку, у которого нет ни телефона, ни кодов: только с
 * сервера (pnpm mfa:reset). При следующем входе её настроят заново.
 */
export async function resetMfa(db: Database, email: string): Promise<'ok' | 'not_found' | 'off'> {
  return db.transaction(async (tx) => {
    const [identity] = await tx
      .select({ userId: authIdentities.userId })
      .from(authIdentities)
      .where(and(eq(authIdentities.provider, 'email'), eq(authIdentities.email, email)));
    if (!identity) return 'not_found';
    const { userId } = identity;
    const removed = await tx
      .delete(staffMfa)
      .where(eq(staffMfa.userId, userId))
      .returning({ userId: staffMfa.userId });
    if (removed.length === 0) return 'off';
    await deleteUserSessions(tx, userId);
    await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
    await audit(tx, { actorId: null, action: 'auth.mfa_reset', entity: 'user', entityId: userId });
    return 'ok';
  });
}

export type Mfa = ReturnType<typeof createMfa>;
