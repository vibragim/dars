import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/ui';
import { ChangePassword, SessionList } from '@/components/me/access';
import { formatLocale } from '@/i18n/messages';
import { longDate } from '@/lib/format';
import { loginHref } from '@/lib/return-to';
import { currentUser } from '@/server/auth/cookies';
import { listSessions } from '@/server/auth/session';
import { getLocale } from '@/server/prefs';
import { getProfile } from '@/server/profile';
import { db } from '@/server/services';
import { getSite } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('me'))('access.title'), robots: { index: false } };
}

/** «Пароль и устройства»: сменить пароль и выйти там, где аккаунт открыт. */
export default async function AccessPage() {
  const user = await currentUser();
  if (!user) redirect(loginHref('/me/access'));
  // команда сначала вводит код приложения: он на «Моё»
  if (!user.mfaSatisfied) redirect('/me?next=/me/access');
  const [t, profile, sessions, locale, site] = await Promise.all([
    getTranslations('me'),
    getProfile(user),
    listSessions(db(), user, new Date()),
    getLocale(),
    getSite(),
  ]);
  return (
    <AuthCard title={t('access.title')}>
      <SessionList
        sessions={sessions.map((s) => ({
          id: s.id,
          label: s.label,
          current: s.current,
          seen: longDate(s.lastSeenAt, site['site.time_zone'], formatLocale(locale)),
        }))}
      />
      {profile.providers.includes('email') ? <ChangePassword email={profile.email} /> : null}
    </AuthCard>
  );
}
