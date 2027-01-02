import 'server-only';
import { count, eq } from 'drizzle-orm';
import { schema } from '@it/db';
import { requiresMfa } from '@it/shared';
import type { SessionUser } from './auth/session';
import { db, mfa } from './services';

export type Profile = {
  role: SessionUser['role'];
  isStaff: boolean;
  mfaEnabled: boolean;
  mfaSatisfied: boolean;
  /** Почта показывается только самому владельцу на его странице профиля. */
  email: string | null;
  providers: Array<'email' | 'vk' | 'yandex'>;
  telegramLinked: boolean;
};

export async function getProfile(user: SessionUser): Promise<Profile> {
  const identities = await db()
    .select({ provider: schema.authIdentities.provider, email: schema.authIdentities.email })
    .from(schema.authIdentities)
    .where(eq(schema.authIdentities.userId, user.userId));
  const [telegram] = await db()
    .select({ n: count() })
    .from(schema.telegramLinks)
    .where(eq(schema.telegramLinks.userId, user.userId));
  const isStaff = requiresMfa(user.role);
  return {
    role: user.role,
    isStaff,
    mfaEnabled: isStaff ? await mfa().isEnabled(user.userId) : false,
    mfaSatisfied: user.mfaSatisfied,
    email: identities.find((i) => i.provider === 'email')?.email ?? null,
    providers: identities.map((i) => i.provider),
    telegramLinked: (telegram?.n ?? 0) > 0,
  };
}
