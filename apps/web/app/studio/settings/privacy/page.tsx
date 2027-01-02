import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OperatorForm } from '@/components/cabinet/operator-form';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { isAllowed } from '@/server/auth/authorize';
import { operator } from '@/server/services';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.operator'))('title'), robots: { index: false } };
}

export default async function OperatorPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('operator.title')} />;
  return (
    <Screen
      title={t('operator.title')}
      intro={t('operator.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      <OperatorForm initial={await operator().get()} />
    </Screen>
  );
}
