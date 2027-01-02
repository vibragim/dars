import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { PlaylistForm } from '@/components/cabinet/playlist-form';
import { isAllowed } from '@/server/auth/authorize';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.playlist'))('title'), robots: { index: false } };
}

export default async function NewPlaylistPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user) return <NoAccess title={t('playlist.title')} />;
  return (
    <Screen
      title={t('playlist.title')}
      intro={t('playlist.intro')}
      back={{ href: '/studio/add', label: t('nav.add') }}
    >
      <PlaylistForm canPublish={isAllowed(user, 'content.publish')} />
    </Screen>
  );
}
