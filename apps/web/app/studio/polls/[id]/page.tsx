import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import Link from '@/components/link';
import { SavedNote } from '@/components/cabinet/action-note';
import { Back, NoAccess } from '@/components/cabinet/parts';
import { Icon } from '@/components/icons';
import { ShareBar } from '@/components/polls/share-bar';
import { PollActions } from '@/components/studio/poll-actions';
import { ActivityBadge } from '@/components/studio/status-badge';
import { CABINET_LOCALE } from '@/i18n/messages';
import { calendarDay } from '@/lib/activity-form';
import { POLL_LIMITS } from '@/lib/poll-limits';
import { share } from '@/lib/poll-view';
import { pickedPlace, siteDays, studioPlaceHref } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.polls'))('pollTitle'), robots: { index: false } };
}

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
};

/** Опрос в кабинете: итоги без голосующих, срок, где показан, действия. */
export default async function StudioPollPage({ params, searchParams }: Props) {
  const user = await teamUser(['poll.create']);
  const t = await getTranslations('cabinet.polls');
  if (!user) return <NoAccess title={t('pollTitle')} />;
  const [{ id }, { saved }] = await Promise.all([params, searchParams]);
  const poll = await polls().teamGet(pollActor(user), id);
  if (!poll) notFound();
  const [days, place, on] = await Promise.all([
    siteDays(POLL_LIMITS.maxDays),
    pickedPlace(poll.place),
    polls().moduleOn(),
  ]);
  const canPublish = isAllowed(user, 'poll.publish');
  const closedOn = poll.closesAt
    ? new Intl.DateTimeFormat(CABINET_LOCALE, { dateStyle: 'long', timeZone: days.zone }).format(
        new Date(poll.closesAt.getTime() - 1),
      )
    : null;
  const deadline =
    poll.status === 'closed'
      ? t('closedOn', { date: closedOn ?? '' })
      : poll.closesOn
        ? t('untilDay', { date: calendarDay(poll.closesOn, CABINET_LOCALE) })
        : t('noDeadline');
  const past = poll.status === 'draft' && poll.closesOn !== null && poll.closesOn < days.today;
  const savedNote =
    saved === 'published'
      ? t(on ? 'savedPublished' : 'savedPublishedHidden')
      : saved === 'draft'
        ? t('savedDraft')
        : null;

  return (
    <div className="flex flex-col gap-5">
      <Back href="/studio/polls">{t('listTitle')}</Back>
      {savedNote ? <SavedNote text={savedNote} /> : null}
      {on ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('moduleOff')}</p>
      )}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-2">{t('pollTitle')}</span>
          <ActivityBadge status={poll.status} />
        </div>
        <h1
          dir="auto"
          className="align-page font-serif text-2xl font-bold whitespace-pre-line wrap-anywhere"
        >
          {poll.question}
        </h1>
      </div>

      <dl className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4">
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">{t('where')}</dt>
          <dd className="min-w-0 wrap-anywhere">
            {place && poll.place ? (
              <>
                {t('whereAlsoPrefix', { kind: t(`kind.${place.kind}`) })}{' '}
                {/* урок открывают те, кто правит материалы; помощнику — просто название */}
                {isAllowed(user, 'content.edit') ? (
                  <Link href={studioPlaceHref(place)} className="text-accent underline">
                    <bdi>{place.title}</bdi>
                  </Link>
                ) : (
                  <bdi className="font-semibold">{place.title}</bdi>
                )}
                {poll.place.trashed ? (
                  <span className="text-ink-2"> · {t('placeTrashed')}</span>
                ) : poll.place.published ? null : (
                  <span className="text-ink-2"> · {t('placeDraft')}</span>
                )}
              </>
            ) : (
              t('whereNews')
            )}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">{t('deadline')}</dt>
          <dd>{deadline}</dd>
        </div>
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">{t('answers')}</dt>
          <dd>{poll.multiple ? t('answersMany') : t('answersOne')}</dd>
        </div>
      </dl>
      {past ? (
        <p className="rounded-xl border border-danger p-4 text-danger">{t('pastDeadline')}</p>
      ) : null}

      <section aria-labelledby="results" className="flex flex-col gap-3">
        <h2 id="results" className="font-serif text-xl font-bold">
          {t('results')}
        </h2>
        <p className="text-ink-2">
          {poll.status === 'draft' ? t('resultsDraft') : t('voters', { count: poll.voters })}
        </p>
        <ul className="flex flex-col gap-3">
          {poll.options.map((o) => {
            const pct = share(o.votes, poll.voters);
            return (
              <li key={o.id} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span dir="auto" className="min-w-0 wrap-anywhere">
                    {o.text}
                  </span>
                  {poll.status === 'draft' ? null : (
                    <span className="shrink-0 text-sm text-ink-2">
                      {t('optionVotes', { count: o.votes, pct })}
                    </span>
                  )}
                </div>
                {poll.status === 'draft' ? null : <ShareBar pct={pct} strong />}
              </li>
            );
          })}
        </ul>
        {poll.multiple && poll.voters > 0 ? (
          <p className="text-sm text-ink-2">{t('multipleShare')}</p>
        ) : null}
        <p className="text-sm text-ink-2">{t('private')}</p>
      </section>

      {poll.status === 'draft' || !on ? null : (
        <Link
          href={`/polls/${poll.id}`}
          className="flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
        >
          <Icon name="eye" width={18} height={18} />
          {t('openOnSite')}
        </Link>
      )}

      <section aria-labelledby="actions" className="flex flex-col gap-3">
        <h2 id="actions" className="font-serif text-xl font-bold">
          {t('actions')}
        </h2>
        <PollActions
          id={poll.id}
          status={poll.status}
          version={poll.version}
          voters={poll.voters}
          canPublish={canPublish}
          moduleOn={on}
          closesOn={poll.closesOn}
          today={days.today}
          lastDate={days.lastDate}
          locale={CABINET_LOCALE}
        />
      </section>
    </div>
  );
}
