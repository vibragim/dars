import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { UpdatePanel } from '@/components/cabinet/update-panel';
import { isAllowed } from '@/server/auth/authorize';
import { siteUpdates } from '@/server/services';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.updates'))('title'), robots: { index: false } };
}

export default async function UpdatesPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'settings.manage')) return <NoAccess title={t('updates.title')} />;
  return (
    <Screen
      title={t('updates.title')}
      intro={t('updates.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <UpdatePanel initial={await siteUpdates().get()} />
    </Screen>
  );
}
