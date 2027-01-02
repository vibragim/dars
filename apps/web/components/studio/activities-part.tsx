import { getTranslations } from 'next-intl/server';
import Link from '@/components/link';
import { LessonPart } from '@/components/cabinet/lesson-part';
import { SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { isAllowed } from '@/server/auth/authorize';
import type { SessionUser } from '@/server/auth/session';
import type { PlaceRef } from '@/server/places';
import { pollActor } from '@/server/polls';
import { quizActor } from '@/server/quizzes';
import { polls, quizzes } from '@/server/services';
import { ActivityBadge } from './status-badge';

/**
 * Опросы и тесты урока или плейлиста в кабинете: что уже есть (и черновики) и
 * кнопки «Новый опрос» / «Новый тест» сразу к этому месту. Кому не готовить ни
 * того ни другого (admin), часть не показывается.
 */
export async function ActivitiesPart({
  user,
  place,
  as,
}: {
  user: SessionUser;
  place: PlaceRef;
  /** Часть урока (свёрнутая строка) или раздел страницы плейлиста. */
  as: 'part' | 'section';
}) {
  const canPoll = isAllowed(user, 'poll.create');
  const canQuiz = isAllowed(user, 'quiz.create');
  if (!canPoll && !canQuiz) return null;
  const t = await getTranslations('cabinet.activities');
  const [pollRows, quizRows] = await Promise.all([
    canPoll ? polls().teamAttached(pollActor(user), place) : null,
    canQuiz ? quizzes().teamAttached(quizActor(user), place) : null,
  ]);
  const pollList = pollRows?.items ?? [];
  const quizList = quizRows?.items ?? [];
  const pollTotal = pollRows?.total ?? 0;
  const quizTotal = quizRows?.total ?? 0;
  const query = `${place.kind === 'lesson' ? 'lesson' : 'playlist'}=${place.id}`;
  const count = pollTotal + quizTotal;
  // в списке — первые из каждого вида; остальные — в разделах «Опросы» и «Тесты»
  const hidden = count - pollList.length - quizList.length;

  const body = (
    <>
      <p className="text-ink-2">{t(`hint.${place.kind}`)}</p>
      {count > 0 ? (
        <ul className="flex flex-col gap-2">
          {pollList.map((p) => (
            <li key={p.id}>
              <Link
                href={`/studio/polls/${p.id}`}
                className="flex min-h-12 items-center gap-3 rounded-xl border border-line p-3 hover:border-accent"
              >
                <Icon name="poll" className="shrink-0 text-accent" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm text-ink-2">{t('poll')}</span>
                  <span dir="auto" className="line-clamp-2 wrap-anywhere">
                    {p.question}
                  </span>
                </span>
                <ActivityBadge status={p.status} />
              </Link>
            </li>
          ))}
          {quizList.map((q) => (
            <li key={q.id}>
              <Link
                href={`/studio/tests/${q.id}`}
                className="flex min-h-12 items-center gap-3 rounded-xl border border-line p-3 hover:border-accent"
              >
                <Icon name="check" className="shrink-0 text-accent" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm text-ink-2">{t('quiz')}</span>
                  <span className="line-clamp-2 wrap-anywhere">
                    <bdi>{q.title}</bdi>
                  </span>
                </span>
                <ActivityBadge status={q.status} />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? <p className="text-sm text-ink-2">{t('more', { count: hidden })}</p> : null}
      <div className="flex flex-wrap gap-3">
        {canPoll ? (
          <Link href={`/studio/polls/new?${query}`} className={SECONDARY}>
            <Icon name="plus" className="me-2" />
            {t('newPoll')}
          </Link>
        ) : null}
        {canQuiz ? (
          <Link href={`/studio/tests/new?${query}`} className={SECONDARY}>
            <Icon name="plus" className="me-2" />
            {t('newQuiz')}
          </Link>
        ) : null}
      </div>
    </>
  );

  if (as === 'part') {
    return (
      <LessonPart
        icon="poll"
        title={t('title')}
        state={
          count > 0
            ? [
                pollTotal > 0 ? t('pollsCount', { count: pollTotal }) : null,
                quizTotal > 0 ? t('quizzesCount', { count: quizTotal }) : null,
              ]
                .filter(Boolean)
                .join(', ')
            : t('add')
        }
        filled={count > 0}
      >
        {body}
      </LessonPart>
    );
  }
  return (
    <section aria-labelledby="playlist-activities" className="flex flex-col gap-3">
      <h2 id="playlist-activities" className="font-serif text-xl font-bold">
        {t('title')}
      </h2>
      {body}
    </section>
  );
}
