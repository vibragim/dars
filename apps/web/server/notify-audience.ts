import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';

/**
 * Кому уведомление можно доставить (ADR 0020). В запросе пользователь — u
 * (users), его настройки — s (notification_settings, LEFT JOIN: строки нет —
 * умолчания). Действующий аккаунт и хотя бы один канал: push в браузере или
 * письма, которые человек включил сам, на подтверждённую почту.
 */
export const ACTIVE_USER = sql`u.status = 'active' AND u.deleted_at IS NULL`;

export const REACHABLE = sql`(EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = u.id)
  OR (coalesce(s.email, false) AND EXISTS (
        SELECT 1 FROM auth_identities a
         WHERE a.user_id = u.id AND a.email IS NOT NULL AND a.email_verified_at IS NOT NULL)))`;

/**
 * Адрес для писем: подтверждённая почта — сначала та, которой входят по
 * паролю, иначе самая ранняя (VK ID, Яндекс ID). Один выбор для обработчика,
 * который шлёт письма, и для страницы настроек, которая показывает, куда.
 */
export async function verifiedEmail(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<string | null> {
  const { authIdentities } = schema;
  const rows = await db
    .select({ email: authIdentities.email, provider: authIdentities.provider })
    .from(authIdentities)
    .where(
      and(
        eq(authIdentities.userId, userId),
        isNotNull(authIdentities.email),
        isNotNull(authIdentities.emailVerifiedAt),
      ),
    )
    .orderBy(asc(authIdentities.createdAt), asc(authIdentities.id));
  return (rows.find((r) => r.provider === 'email') ?? rows[0])?.email ?? null;
}
