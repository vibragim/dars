import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { PollWizard } from '@/components/studio/poll-wizard';
import { POLL_LIMITS } from '@/lib/poll-limits';
import { pickedPlace, placeFromQuery, siteDays, studioPlaceHref } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { polls } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.polls'))('newTitle'), robots: { index: false } };
}

type Props = {
  searchParams: Promise<{ lesson?: string | string[]; playlist?: string | string[] }>;
};

/** Новый опрос; со страницы урока или плейлиста — сразу к нему. */
export default async function NewPollPage({ searchParams }: Props) {
  const user = await teamUser(['poll.create']);
  const t = await getTranslations('cabinet');
  if (!user) return <NoAccess title={t('polls.newTitle')} />;
  const [place, days, on] = await Promise.all([
    placeFromQuery(await searchParams),
    siteDays(POLL_LIMITS.maxDays),
    polls().moduleOn(),
  ]);
  // к уроку — тем, кто может его открыть (помощнику — к «Добавить»)
  const back =
    place && isAllowed(user, 'content.edit')
      ? { href: studioPlaceHref(place), label: t(`polls.backTo.${place.kind}`) }
      : { href: '/studio/add', label: t('nav.add') };
  return (
    <Screen title={t('polls.newTitle')} intro={t('polls.newIntro')} back={back}>
      {on ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('polls.moduleOff')}</p>
      )}
      <PollWizard
        pollId={null}
        version={null}
        initial={{
          question: '',
          options: ['', ''],
          multiple: false,
          place: await pickedPlace(place),
          closesOn: '',
        }}
        canPublish={isAllowed(user, 'poll.publish')}
        today={days.today}
        lastDate={days.lastDate}
        zoneLabel={days.zoneLabel}
      />
    </Screen>
  );
}
