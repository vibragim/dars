import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { PollWizard } from '@/components/studio/poll-wizard';
import { POLL_LIMITS } from '@/lib/poll-limits';
import { pickedPlace, siteDays } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.polls'))('editTitle'), robots: { index: false } };
}

type Props = { params: Promise<{ id: string }> };

/** Правка черновика. Опубликованный опрос не меняют: за него уже голосуют. */
export default async function EditPollPage({ params }: Props) {
  const user = await teamUser(['poll.create']);
  const t = await getTranslations('cabinet.polls');
  if (!user) return <NoAccess title={t('editTitle')} />;
  const { id } = await params;
  const poll = await polls().teamGet(pollActor(user), id);
  if (!poll) notFound();
  if (poll.status !== 'draft') redirect(`/studio/polls/${poll.id}`);
  const [days, place] = await Promise.all([siteDays(POLL_LIMITS.maxDays), pickedPlace(poll.place)]);
  return (
    <Screen
      title={t('editTitle')}
      back={{ href: `/studio/polls/${poll.id}`, label: t('pollTitle') }}
    >
      <PollWizard
        pollId={poll.id}
        version={poll.version}
        initial={{
          question: poll.question,
          options: poll.options.map((o) => o.text),
          multiple: poll.multiple,
          place,
          closesOn: poll.closesOn ?? '',
        }}
        canPublish={isAllowed(user, 'poll.publish')}
        today={days.today}
        lastDate={days.lastDate}
        zoneLabel={days.zoneLabel}
      />
    </Screen>
  );
}
