import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { SocialForm } from '@/components/cabinet/social-form';
import { isAllowed } from '@/server/auth/authorize';
import { getSite } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.social'))('title'), robots: { index: false } };
}

export default async function SocialPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('social.title')} />;
  const site = await getSite();
  return (
    <Screen
      title={t('social.title')}
      intro={t('social.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <SocialForm initial={site['site.social']} />
    </Screen>
  );
}
