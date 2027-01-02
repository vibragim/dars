import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { TabsForm } from '@/components/cabinet/tabs-form';
import { isAllowed } from '@/server/auth/authorize';
import { siteEditor } from '@/server/services';
import { getSite } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.tabs'))('title'), robots: { index: false } };
}

export default async function TabsPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('tabs.title')} />;
  const [site, tabs] = await Promise.all([getSite(), siteEditor().tabs()]);
  const { enabled, default: main } = site['site.locales'];
  return (
    <Screen
      title={t('tabs.title')}
      intro={t('tabs.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <TabsForm initial={tabs} main={main} others={enabled.filter((l) => l !== main)} />
    </Screen>
  );
}
