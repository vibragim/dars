import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { YoutubeWizard } from '@/components/cabinet/youtube-wizard';
import { isAllowed } from '@/server/auth/authorize';
import { youtubeKey } from '@/server/services';
import { getSite } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.youtube'))('title'), robots: { index: false } };
}

export default async function YoutubePage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'import.manage')) return <NoAccess title={t('youtube.title')} />;
  const [source, site] = await Promise.all([youtubeKey().source(), getSite()]);
  const back = isAllowed(user, 'site.configure')
    ? { href: '/studio/settings', label: t('nav.settings') }
    : { href: '/studio/add', label: t('nav.add') };
  return (
    <Screen title={t('youtube.title')} back={back}>
      <YoutubeWizard
        source={source}
        canSetKey={isAllowed(user, 'settings.manage')}
        canPublish={isAllowed(user, 'content.publish')}
        channel={site['site.social'].youtube ?? ''}
      />
    </Screen>
  );
}
