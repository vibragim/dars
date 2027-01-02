import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/ui';
import { DeleteAccountForm } from '@/components/me/delete-account';
import { loginHref } from '@/lib/return-to';
import { currentUser } from '@/server/auth/cookies';
import { getProfile } from '@/server/profile';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('me'))('delete.title'), robots: { index: false } };
}

export default async function DeleteAccountPage() {
  const user = await currentUser();
  if (!user) redirect(loginHref('/me/delete'));
  const profile = await getProfile(user);
  if (profile.isStaff) redirect('/me');
  const t = await getTranslations('me');
  return (
    <AuthCard title={t('delete.title')}>
      <p>{t('delete.what')}</p>
      <p className="text-ink-2">{t('delete.stays')}</p>
      <DeleteAccountForm withPassword={profile.providers.includes('email')} />
    </AuthCard>
  );
}
