import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { ColorForm } from '@/components/cabinet/color-form';
import { siteAssets } from '@/lib/site-assets';
import { isAllowed } from '@/server/auth/authorize';
import { getSite, getSiteText, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.color'))('title'), robots: { index: false } };
}

export default async function ColorPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('color.title')} />;
  const [site, ctx] = await Promise.all([getSite(), getTextContext()]);
  const { name } = await getSiteText(ctx.locale);
  return (
    <Screen
      title={t('color.title')}
      intro={t('color.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <ColorForm
        initial={site['site.palette']}
        name={name}
        mark={siteAssets(site['site.assets']).mark}
      />
    </Screen>
  );
}
