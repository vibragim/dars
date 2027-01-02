import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import Link from '@/components/link';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { PRIMARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { ActivityBadge } from '@/components/studio/status-badge';
import { StudioNav } from '@/components/studio/studio-nav';
import { TeamPager } from '@/components/studio/team-pager';
import { parsePage } from '@/lib/format';
import { liveWhen, postDay } from '@/lib/news-view';
import { isAllowed } from '@/server/auth/authorize';
import { newsActor } from '@/server/news-posts';
import { newsPosts } from '@/server/services';
import { getSite } from '@/server/site-config';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.news'))('listTitle'), robots: { index: false } };
}

type Props = { searchParams: Promise<{ page?: string | string[] }> };

/** «Новости» в кабинете: черновики сверху, потом опубликованные, новые первыми. */
export default async function StudioNewsPage({ searchParams }: Props) {
  const user = await teamUser(['announcement.publish']);
  const t = await getTranslations('cabinet.news');
  if (!user) return <NoAccess title={t('listTitle')} />;
  const page = parsePage((await searchParams).page);
  const service = newsPosts();
  const [list, on, site] = await Promise.all([
    service.teamList(newsActor(user), { page }),
    service.modules(),
    getSite(),
  ]);
  if (!list) return <NoAccess title={t('listTitle')} />;
  if (page > 1 && list.items.length === 0) notFound();
  const zone = site['site.time_zone'];
  const now = new Date();

  return (
    <Screen title={t('listTitle')} intro={t('listIntro')}>
      <StudioNav current="news" allowed={(p) => isAllowed(user, p)} />
      {on.news ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('moduleOff')}</p>
      )}
      {on.news && !on.live ? (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('liveOff')}</p>
      ) : null}
      {on.news ? (
        <Link href="/studio/news/new" className={`${PRIMARY} self-start`}>
          <Icon name="plus" className="me-2" />
          {t('new')}
        </Link>
      ) : null}
      {list.items.length === 0 ? (
        // «Нажмите „Новая запись“» — только когда кнопка есть
        on.news ? (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
        ) : null
      ) : (
        <ul className="flex flex-col gap-3">
          {list.items.map((p) => (
            <li key={p.id}>
              <Link
                href={`/studio/news/${p.id}`}
                className="flex min-h-16 flex-col gap-2 rounded-2xl border border-line bg-surface p-4 hover:border-accent"
              >
                <span className="flex flex-wrap items-start justify-between gap-2">
                  <span dir="auto" className="line-clamp-2 min-w-0 font-semibold wrap-anywhere">
                    {p.title}
                  </span>
                  <ActivityBadge status={p.status} />
                </span>
                <span className="flex items-start gap-1.5 text-sm text-ink-2">
                  <Icon
                    name={p.kind === 'live' ? 'live' : 'news'}
                    width={16}
                    height={16}
                    className="mt-0.5 shrink-0"
                  />
                  <span className="min-w-0">
                    {p.kind === 'live' && p.startsAt
                      ? t('liveOn', liveWhen(p.startsAt, zone, 'ru', now))
                      : t('kind.announcement')}
                    {' · '}
                    {p.status === 'draft'
                      ? t('createdOn', { date: postDay(p.createdAt, zone, 'ru', now) })
                      : t('publishedOn', {
                          date: postDay(p.publishedAt ?? p.createdAt, zone, 'ru', now),
                        })}
                    {p.notifiedAt ? ` · ${t('notifiedShort')}` : null}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <TeamPager
        page={page}
        more={list.more}
        href={(n) => (n > 1 ? `/studio/news?page=${n}` : '/studio/news')}
      />
    </Screen>
  );
}
