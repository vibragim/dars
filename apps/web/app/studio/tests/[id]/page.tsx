import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import Link from '@/components/link';
import { SavedNote } from '@/components/cabinet/action-note';
import { Back, NoAccess } from '@/components/cabinet/parts';
import { Icon } from '@/components/icons';
import { QuizActions } from '@/components/studio/quiz-actions';
import { ActivityBadge } from '@/components/studio/status-badge';
import { pickedPlace, studioPlaceHref } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.quizzes'))('quizTitle'),
    robots: { index: false },
  };
}

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
};

/**
 * Тест в кабинете: вопросы с верными ответами и сводка без имён — сколько
 * попыток, сколько человек, средний результат и доля верных по каждому вопросу.
 */
export default async function StudioTestPage({ params, searchParams }: Props) {
  const user = await teamUser(['quiz.create']);
  const t = await getTranslations('cabinet.quizzes');
  if (!user) return <NoAccess title={t('quizTitle')} />;
  const [{ id }, { saved }] = await Promise.all([params, searchParams]);
  const quiz = await quizzes().teamGet(quizActor(user), id);
  if (!quiz) notFound();
  const [place, on] = await Promise.all([pickedPlace(quiz.place), quizzes().moduleOn()]);
  const savedNote =
    saved === 'published'
      ? t(on ? 'savedPublished' : 'savedPublishedHidden')
      : saved === 'draft'
        ? t('savedDraft')
        : saved === 'fixed'
          ? t('savedFixed')
          : null;
  const { stats } = quiz;

  return (
    <div className="flex flex-col gap-5">
      <Back href="/studio/tests">{t('listTitle')}</Back>
      {savedNote ? <SavedNote text={savedNote} /> : null}
      {on ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('moduleOff')}</p>
      )}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-2">{t('quizTitle')}</span>
          <ActivityBadge status={quiz.status} />
        </div>
        <h1 className="font-serif text-2xl font-bold wrap-anywhere">
          <bdi>{quiz.title}</bdi>
        </h1>
        {quiz.intro ? (
          <p dir="auto" className="align-page whitespace-pre-line text-ink-2 wrap-anywhere">
            {quiz.intro}
          </p>
        ) : null}
      </div>

      <dl className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4">
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">{t('where')}</dt>
          <dd className="min-w-0 wrap-anywhere">
            {place && quiz.place ? (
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
                {quiz.place.trashed ? (
                  <span className="text-ink-2"> · {t('placeTrashed')}</span>
                ) : quiz.place.published ? null : (
                  <span className="text-ink-2"> · {t('placeDraft')}</span>
                )}
              </>
            ) : (
              t('whereNews')
            )}
          </dd>
        </div>
        {quiz.status === 'published' ? (
          <div className="flex flex-wrap gap-x-3">
            <dt className="text-ink-2">{t('passed')}</dt>
            <dd>
              {stats.attempts === 0
                ? t('noAttempts')
                : t('statsLine', {
                    attempts: stats.attempts,
                    people: stats.people,
                    average: stats.averagePct ?? 0,
                  })}
            </dd>
          </div>
        ) : null}
      </dl>

      <section aria-labelledby="questions" className="flex flex-col gap-3">
        <h2 id="questions" className="font-serif text-xl font-bold">
          {t('questionsTitle', { count: quiz.questions.length })}
        </h2>
        <ol className="flex flex-col gap-3">
          {quiz.questions.map((q, i) => (
            <li
              key={q.id}
              className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4"
            >
              <p className="font-semibold wrap-anywhere">
                <span className="text-ink-2">{i + 1}. </span>
                <span dir="auto" className="whitespace-pre-line">
                  {q.text}
                </span>
              </p>
              <ul className="flex flex-col gap-1">
                {q.options.map((o) => (
                  <li key={o.id} className="flex items-start gap-2">
                    {o.correct ? (
                      <Icon
                        name="check"
                        className="mt-0.5 shrink-0 text-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <span aria-hidden="true" className="size-6 shrink-0" />
                    )}
                    <span
                      dir="auto"
                      className={`min-w-0 wrap-anywhere ${o.correct ? 'font-semibold' : ''}`}
                    >
                      {o.text}
                    </span>
                    {o.correct ? <span className="sr-only">{t('correctMark')}</span> : null}
                  </li>
                ))}
              </ul>
              {q.explanation ? (
                <p
                  dir="auto"
                  className="align-page text-sm whitespace-pre-line text-ink-2 wrap-anywhere"
                >
                  {q.explanation}
                </p>
              ) : null}
              {q.rightPct === null ? null : (
                <p className="text-sm">{t('rightShare', { pct: q.rightPct })}</p>
              )}
            </li>
          ))}
        </ol>
        <p className="text-sm text-ink-2">{t('private')}</p>
      </section>

      {quiz.status === 'published' && on ? (
        <Link
          href={`/tests/${quiz.id}`}
          className="flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
        >
          <Icon name="eye" width={18} height={18} />
          {t('openOnSite')}
        </Link>
      ) : null}

      <section aria-labelledby="actions" className="flex flex-col gap-3">
        <h2 id="actions" className="font-serif text-xl font-bold">
          {t('actions')}
        </h2>
        <QuizActions
          id={quiz.id}
          status={quiz.status}
          version={quiz.version}
          attempts={stats.attempts}
          canPublish={isAllowed(user, 'quiz.publish')}
          moduleOn={on}
        />
      </section>
    </div>
  );
}
