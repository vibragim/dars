import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { NewsWizard } from '@/components/studio/news-wizard';
import { emptyNews } from '@/lib/news-form';
import { NEWS_LIMITS } from '@/lib/news-limits';
import { zoneName } from '@/lib/zone-time';
import { siteDays } from '@/server/activity-pages';
import { newsActor } from '@/server/news-posts';
import { newsPosts } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.news'))('newTitle'), robots: { index: false } };
}

type Props = { searchParams: Promise<{ kind?: string | string[] }> };

/** Новая запись «Новостей»; ?kind=live — сразу анонс эфира. */
export default async function NewNewsPage({ searchParams }: Props) {
  const user = await teamUser(['announcement.publish']);
  const t = await getTranslations('cabinet');
  if (!user) return <NoAccess title={t('news.newTitle')} />;
  const actor = newsActor(user);
  const [{ kind }, days, on, audience] = await Promise.all([
    searchParams,
    siteDays(NEWS_LIMITS.maxDays),
    newsPosts().modules(),
    newsPosts().audience(actor),
  ]);
  return (
    <Screen
      title={t('news.newTitle')}
      intro={t('news.newIntro')}
      back={{ href: '/studio/add', label: t('nav.add') }}
    >
      {/* «Новости» выключены — сохранить запись нельзя: не даём заполнять мастер зря */}
      {on.news ? (
        <NewsWizard
          postId={null}
          version={null}
          published={false}
          initial={emptyNews(kind === 'live' && on.live ? 'live' : 'announcement')}
          zone={days.zone}
          today={days.today}
          lastDate={days.lastDate}
          zoneLabel={days.zoneLabel}
          zoneShort={zoneName(days.zone, 'ru', new Date(), 'short')}
          audience={audience}
          notifiedOn={null}
          liveOn={on.live}
        />
      ) : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('news.moduleOff')}</p>
      )}
    </Screen>
  );
}
