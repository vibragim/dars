import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { LanguagesForm } from '@/components/cabinet/languages-form';
import { isAllowed } from '@/server/auth/authorize';
import { getSite } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.languages'))('title'), robots: { index: false } };
}

export default async function LanguagesPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('languages.title')} />;
  const { enabled, default: main } = (await getSite())['site.locales'];
  return (
    <Screen
      title={t('languages.title')}
      intro={t('languages.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <LanguagesForm initial={enabled} main={main} />
    </Screen>
  );
}
