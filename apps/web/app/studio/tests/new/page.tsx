import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { QuizWizard } from '@/components/studio/quiz-wizard';
import { emptyQuestion } from '@/lib/activity-form';
import { pickedPlace, placeFromQuery, studioPlaceHref } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { quizzes } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.quizzes'))('newTitle'),
    robots: { index: false },
  };
}

type Props = {
  searchParams: Promise<{ lesson?: string | string[]; playlist?: string | string[] }>;
};

/** Новый тест; со страницы урока или плейлиста — сразу к нему. */
export default async function NewTestPage({ searchParams }: Props) {
  const user = await teamUser(['quiz.create']);
  const t = await getTranslations('cabinet');
  if (!user) return <NoAccess title={t('quizzes.newTitle')} />;
  const [place, on] = await Promise.all([placeFromQuery(await searchParams), quizzes().moduleOn()]);
  // к уроку — тем, кто может его открыть (помощнику — к «Добавить»)
  const back =
    place && isAllowed(user, 'content.edit')
      ? { href: studioPlaceHref(place), label: t(`quizzes.backTo.${place.kind}`) }
      : { href: '/studio/add', label: t('nav.add') };
  return (
    <Screen title={t('quizzes.newTitle')} intro={t('quizzes.newIntro')} back={back}>
      {on ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('quizzes.moduleOff')}</p>
      )}
      <QuizWizard
        quizId={null}
        version={null}
        initial={{
          title: '',
          intro: '',
          questions: [emptyQuestion()],
          place: await pickedPlace(place),
        }}
        canPublish={isAllowed(user, 'quiz.publish')}
        locked={false}
      />
    </Screen>
  );
}
