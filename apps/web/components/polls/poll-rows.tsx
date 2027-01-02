import { getTranslations } from 'next-intl/server';
import { Icon } from '@/components/icons';
import Link from '@/components/link';
import { formatLocale } from '@/i18n/messages';
import { lastDay } from '@/lib/poll-view';
import type { PollView } from '@/server/polls';
import { getSite, getTextContext } from '@/server/site-config';

/** Открытые опросы строками: вопрос, свой голос или срок, ссылка на страницу опроса. */
export async function PollRows({ polls }: { polls: readonly PollView[] }) {
  if (polls.length === 0) return null;
  const [t, site, ctx] = await Promise.all([getTranslations('polls'), getSite(), getTextContext()]);
  const locale = formatLocale(ctx.locale);
  const hint = (poll: PollView) =>
    poll.mine
      ? t('youVoted')
      : poll.closesAt
        ? t('until', { date: lastDay(poll.closesAt, site['site.time_zone'], locale) })
        : t('voteNow');
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">{t('more')}</h3>
      <ul className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-surface">
        {polls.map((poll) => (
          <li key={poll.id}>
            <Link href={`/polls/${poll.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span dir="auto" className="align-page line-clamp-2 font-semibold wrap-anywhere">
                  {poll.question}
                </span>
                <span className="text-sm text-ink-2">{hint(poll)}</span>
              </span>
              <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
