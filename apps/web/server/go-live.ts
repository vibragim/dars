import { and, eq, inArray, like, sql } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import { audit } from './audit';
import { eraseListener } from './auth/delete-account';
import { hmac } from './crypto';

const s = schema;

export type GoLiveReport = { mfaRestored: boolean; teachers: number; listeners: number };

/**
 * Убрать из базы показа то, чего не должно быть на настоящем сайте (ADR 0032):
 * отключённый код из приложения и временные входы admin и student с простым
 * паролем. Материалы, подборки и настройки сайта не меняются. Преподаватель
 * остаётся той же записью, новую ссылку для входа выдаёт create-owner.ts.
 * Повторный запуск ничего не портит.
 */
export async function removeDemoAccess(deps: {
  db: Database;
  secret: string;
  /** DEMO_LOGIN_DOMAIN сервера показа: по нему узнаём временные входы. */
  domain: string;
  now?: () => Date;
}): Promise<GoLiveReport> {
  const { db, secret, domain } = deps;
  if (!/^[a-z0-9-]{1,40}$/.test(domain)) throw new Error('go-live: bad demo domain');
  const at = deps.now?.() ?? new Date();

  return db.transaction(async (tx) => {
    // Триггер ставили вручную только на сервере показа; имя таблицы берём из базы.
    const { rows } = await tx.execute<{ tbl: string; fn: string }>(sql`
      SELECT format('%I.%I', n.nspname, c.relname) AS tbl, t.tgfoid::regprocedure::text AS fn
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE t.tgname = 'demo_no_mfa' AND NOT t.tgisinternal`);
    for (const { tbl, fn } of rows) {
      await tx.execute(sql.raw(`DROP TRIGGER demo_no_mfa ON ${tbl}`));
      // функцией могла пользоваться не только эта таблица: чужую не удаляем
      await tx.execute(
        sql.raw(
          `DO $$ BEGIN DROP FUNCTION ${fn}; EXCEPTION WHEN dependent_objects_still_exist THEN NULL; END $$`,
        ),
      );
    }

    const demo = await tx
      .select({ userId: s.users.id, role: s.users.role, address: s.authIdentities.subject })
      .from(s.authIdentities)
      .innerJoin(s.users, eq(s.users.id, s.authIdentities.userId))
      .where(
        and(eq(s.authIdentities.provider, 'email'), like(s.authIdentities.subject, `%@${domain}`)),
      );
    const keys = demo.map((d) => hmac(secret, `email:${d.address}`));
    const listeners = demo.filter((d) => d.role === 'listener');
    const team = demo.filter((d) => d.role !== 'listener').map((d) => d.userId);

    for (const [i, d] of demo.entries()) {
      if (d.role === 'listener') {
        await eraseListener(tx, secret, { userId: d.userId, accountKey: keys[i], at });
      }
    }
    if (team.length > 0) {
      await tx
        .delete(s.authIdentities)
        .where(and(inArray(s.authIdentities.userId, team), eq(s.authIdentities.provider, 'email')));
      for (const table of [s.emailTokens, s.sessions, s.trustedDevices, s.staffMfa]) {
        await tx.delete(table).where(inArray(table.userId, team));
      }
    }
    if (keys.length > 0) await tx.delete(s.authThrottle).where(inArray(s.authThrottle.key, keys));
    // остальная команда входила без кода: после возврата защиты пусть войдёт заново
    if (rows.length > 0) {
      const staff = tx
        .select({ id: s.users.id })
        .from(s.users)
        .where(sql`${s.users.role} <> 'listener'`);
      await tx.delete(s.sessions).where(inArray(s.sessions.userId, staff));
      await tx.delete(s.trustedDevices).where(inArray(s.trustedDevices.userId, staff));
    }
    await audit(tx, { action: 'site.demo_access_removed', entity: 'site', entityId: null });
    return { mfaRestored: rows.length > 0, teachers: team.length, listeners: listeners.length };
  });
}
