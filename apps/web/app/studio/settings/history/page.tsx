import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { NoAccess, Screen } from '@/components/cabinet/parts';
import { RestoreButton } from '@/components/cabinet/restore-button';
import { isAllowed } from '@/server/auth/authorize';
import { siteEditor } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.history'))('title'), robots: { index: false } };
}

export default async function HistoryPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('history.title')} />;
  const [site, { locale }, versions] = await Promise.all([
    getSite(),
    getTextContext(),
    siteEditor().versions(),
  ]);
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: site['site.time_zone'],
  });
  return (
    <Screen
      title={t('history.title')}
      intro={t('history.intro')}
      back={{ href: '/studio/settings', label: t('nav.settings') }}
    >
      {versions.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
          {t('history.empty')}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {versions.map((v, i) => (
            <li
              key={v.id}
              className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
            >
              <div>
                <p className="font-semibold">
                  {v.changed.length === 0
                    ? t('history.initial')
                    : v.changed.map((c) => t(`history.changes.${c}`)).join(', ')}
                </p>
                <p className="text-sm text-ink-2">{when.format(v.at)}</p>
              </div>
              {i === 0 ? (
                <p className="text-sm font-semibold text-success">{t('history.current')}</p>
              ) : (
                <RestoreButton id={v.id} label={when.format(v.at)} />
              )}
            </li>
          ))}
        </ol>
      )}
    </Screen>
  );
}
