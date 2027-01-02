import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { LogoForm } from '@/components/cabinet/logo-form';
import { NameForm } from '@/components/cabinet/name-form';
import { siteAssets } from '@/lib/site-assets';
import { isAllowed } from '@/server/auth/authorize';
import { getSite } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.name'))('title'), robots: { index: false } };
}

export default async function NamePage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('name.title')} />;
  const site = await getSite();
  const { enabled, default: main } = site['site.locales'];
  const { mark } = siteAssets(site['site.assets']);
  return (
    <Screen
      title={t('name.title')}
      intro={t('name.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <NameForm
        initial={{
          name: site['site.name'],
          description: site['site.description'],
          greeting: site['site.greeting'] ?? {},
        }}
        main={main}
        others={enabled.filter((l) => l !== main)}
        mark={mark}
        palette={site['site.palette']}
      />
      <hr className="border-line" />
      <LogoForm current={mark} />
    </Screen>
  );
}
