import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { NewsWizard } from '@/components/studio/news-wizard';
import { NEWS_LIMITS } from '@/lib/news-limits';
import { postDay } from '@/lib/news-view';
import { zoneName } from '@/lib/zone-time';
import { siteDays } from '@/server/activity-pages';
import { newsActor } from '@/server/news-posts';
import { newsPosts } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.news'))('editTitle'), robots: { index: false } };
}

type Props = { params: Promise<{ id: string }> };

/**
 * Правка записи — и черновика, и опубликованной: опечатка, новое время эфира,
 * ссылка на запись эфира. Вид записи (объявление или эфир) не меняется.
 */
export default async function EditNewsPage({ params }: Props) {
  const user = await teamUser(['announcement.publish']);
  const t = await getTranslations('cabinet.news');
  if (!user) return <NoAccess title={t('editTitle')} />;
  const actor = newsActor(user);
  const post = await newsPosts().teamGet(actor, (await params).id);
  if (!post) notFound();
  const [days, on, audience] = await Promise.all([
    siteDays(NEWS_LIMITS.maxDays),
    newsPosts().modules(),
    newsPosts().audience(actor),
  ]);
  const now = new Date();
  // модуль выключен — сохранить правку нельзя: вместо мастера — почему
  const off = post.kind === 'live' ? !on.live : !on.news;
  return (
    <Screen
      title={t('editTitle')}
      back={{ href: `/studio/news/${post.id}`, label: t('postTitle') }}
    >
      {off ? (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">
          {t(on.news ? 'liveOff' : 'moduleOff')}
        </p>
      ) : (
        <NewsWizard
          postId={post.id}
          version={post.version}
          published={post.status === 'published'}
          initial={{
            kind: post.kind,
            title: post.title,
            body: post.body,
            link: post.link ?? '',
            startsOn: post.startsOn ?? '',
            startsTime: post.startsTime ?? '',
            platform: post.platform ?? '',
          }}
          zone={days.zone}
          today={days.today}
          lastDate={days.lastDate}
          zoneLabel={days.zoneLabel}
          zoneShort={zoneName(days.zone, 'ru', now, 'short')}
          audience={audience}
          notifiedOn={post.notifiedAt ? postDay(post.notifiedAt, days.zone, 'ru', now) : null}
          liveOn={on.live}
        />
      )}
    </Screen>
  );
}
