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
import { isAllowed } from '@/server/auth/authorize';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { getSite } from '@/server/site-config';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.polls'))('listTitle'), robots: { index: false } };
}

type Props = { searchParams: Promise<{ page?: string | string[] }> };

/** Опросы в кабинете: черновики сверху, потом идущие и завершённые. */
export default async function StudioPollsPage({ searchParams }: Props) {
  const user = await teamUser(['poll.create']);
  const t = await getTranslations('cabinet.polls');
  if (!user) return <NoAccess title={t('listTitle')} />;
  const page = parsePage((await searchParams).page);
  const service = polls();
  const [list, on, site] = await Promise.all([
    service.teamList(pollActor(user), { page }),
    service.moduleOn(),
    getSite(),
  ]);
  if (!list) return <NoAccess title={t('listTitle')} />;
  if (page > 1 && list.items.length === 0) notFound();
  const date = new Intl.DateTimeFormat('ru', {
    dateStyle: 'long',
    timeZone: site['site.time_zone'],
  });

  return (
    <Screen title={t('listTitle')} intro={t('listIntro')}>
      <StudioNav current="polls" allowed={(p) => isAllowed(user, p)} />
      {on ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('moduleOff')}</p>
      )}
      <Link href="/studio/polls/new" className={`${PRIMARY} self-start`}>
        <Icon name="plus" className="me-2" />
        {t('new')}
      </Link>
      {list.items.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.items.map((p) => (
            <li key={p.id}>
              <Link
                href={`/studio/polls/${p.id}`}
                className="flex min-h-16 flex-col gap-2 rounded-2xl border border-line bg-surface p-4 hover:border-accent"
              >
                <span className="flex flex-wrap items-start justify-between gap-2">
                  <span dir="auto" className="line-clamp-2 min-w-0 font-semibold wrap-anywhere">
                    {p.question}
                  </span>
                  <ActivityBadge status={p.status} />
                </span>
                <span className="text-sm text-ink-2">
                  {p.status === 'draft'
                    ? t('createdOn', { date: date.format(p.createdAt) })
                    : t('votersOn', {
                        count: p.voters,
                        date: date.format(p.publishedAt ?? p.createdAt),
                      })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <TeamPager
        page={page}
        more={list.more}
        href={(n) => (n > 1 ? `/studio/polls?page=${n}` : '/studio/polls')}
      />
    </Screen>
  );
}
