import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { Back } from '@/components/back';
import { Icon } from '@/components/icons';
import { placeLink } from '@/components/polls/poll-block';
import { QuizRunner } from '@/components/quizzes/quiz-runner';
import { formatLocale } from '@/i18n/messages';
import { calendarDay } from '@/lib/activity-form';
import { shorten } from '@/lib/news-view';
import { postDay } from '@/lib/news-view';
import { loginHref } from '@/lib/return-to';
import { currentUser } from '@/server/auth/cookies';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';
import { getNavLabel, getSite, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

const getQuiz = cache(async (id: string) => {
  const user = await currentUser();
  return quizzes().forTaking(user ? quizActor(user) : null, id);
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const quiz = await getQuiz((await params).id);
  if (!quiz) notFound();
  const t = await getTranslations('quizzes');
  const intro = quiz.intro?.replace(/\s+/g, ' ').trim();
  const about = `${t('kind')} · ${t('questions', { count: quiz.questionCount })}`;
  return {
    title: shorten(quiz.title, 70),
    description: shorten([about, intro].filter(Boolean).join('. '), 160),
    alternates: { canonical: `/tests/${quiz.id}` },
  };
}

/** Тест знаний: вопросы, проверка на сервере, итоги и когда повторить. */
export default async function QuizPage({ params }: Props) {
  const { id } = await params;
  const quiz = await getQuiz(id);
  if (!quiz) notFound();
  const [t, tn, ctx, site] = await Promise.all([
    getTranslations('quizzes'),
    getTranslations('news'),
    getTextContext(),
    getSite(),
  ]);
  const place = await placeLink(quiz.place);
  // тексты на чеченском пока русские: и даты — по-русски (i18n/messages.ts)
  const dates = formatLocale(ctx.locale);
  const last = quiz.mine ? postDay(quiz.mine.last.at, site['site.time_zone'], dates) : null;
  const next = quiz.mine?.review.dueOn ? calendarDay(quiz.mine.review.dueOn, dates, false) : null;
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/news">{(await getNavLabel('news', ctx.locale)) ?? tn('title')}</Back>
      </div>
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-accent">
          <Icon name="check" width={18} height={18} />
          {t('kind')} · {t('questions', { count: quiz.questionCount })}
        </p>
        <h1 className="font-serif text-3xl font-bold">
          <bdi>{quiz.title}</bdi>
        </h1>
        {quiz.intro ? (
          <p dir="auto" className="align-page whitespace-pre-line">
            {quiz.intro}
          </p>
        ) : null}
        {quiz.mine && last ? (
          <p className={quiz.mine.due ? 'font-semibold text-accent' : 'text-ink-2'}>
            {t('history', {
              score: quiz.mine.best.score,
              total: quiz.mine.best.total,
              date: last,
            })}{' '}
            {quiz.mine.due
              ? t('dueNow')
              : next
                ? t('nextReview', { date: next })
                : t('reviewDoneShort')}
          </p>
        ) : null}
        {place ? (
          <Link
            href={place.href}
            className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
          >
            <bdi>{place.label}</bdi>
          </Link>
        ) : null}
      </div>
      <QuizRunner
        quizId={quiz.id}
        questions={quiz.questions}
        canTake={quiz.canTake}
        loginHref={loginHref(`/tests/${quiz.id}`)}
      />
    </div>
  );
}
