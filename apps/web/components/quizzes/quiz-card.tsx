import Link from '@/components/link';
import { useTranslations } from 'next-intl';
import { Icon } from '@/components/icons';

type Score = { score: number; total: number };

export type QuizCardData = {
  id: string;
  title: string;
  questionCount: number;
  /**
   * Свои попытки: лучший и последний результат, пора ли повторить и когда
   * следующее повторение («31 декабря»; null — повторять больше не нужно).
   */
  mine: { best: Score; last: Score; due: boolean; nextOn: string | null } | null;
  /** «К уроку «…»» — где ещё виден тест. */
  placeLabel?: string | null;
};

/**
 * Тест в ленте, у урока, на Главной: ссылка на прохождение. detailed — для
 * «Моих тестов»: последний результат и день следующего повторения.
 */
export function QuizCard({
  quiz,
  level = 2,
  detailed = false,
}: {
  quiz: QuizCardData;
  level?: 2 | 3;
  detailed?: boolean;
}) {
  const t = useTranslations('quizzes');
  const Heading = `h${level}` as const;
  const mine = quiz.mine;
  return (
    <article className="relative flex min-h-16 items-center gap-4 rounded-2xl border border-line bg-surface p-4 hover:border-accent">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
        <Icon name="check" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm text-ink-2">
          {t('kind')} · {t('questions', { count: quiz.questionCount })}
        </span>
        <Heading className="font-semibold">
          {/* вся карточка — одна ссылка: растянута на карточку */}
          <Link
            href={`/tests/${quiz.id}`}
            className="after:absolute after:inset-0 after:rounded-2xl"
          >
            <bdi>{quiz.title}</bdi>
          </Link>
        </Heading>
        {mine && detailed ? (
          <>
            <span className="text-sm text-ink-2">
              {mine.last.score === mine.best.score && mine.last.total === mine.best.total
                ? t('lastResult', { score: mine.last.score, total: mine.last.total })
                : t('lastAndBest', {
                    score: mine.last.score,
                    total: mine.last.total,
                    best: mine.best.score,
                    bestTotal: mine.best.total,
                  })}
            </span>
            <span className={`text-sm ${mine.due ? 'font-semibold text-accent' : 'text-ink-2'}`}>
              {mine.due
                ? t('dueNow')
                : mine.nextOn
                  ? t('nextReview', { date: mine.nextOn })
                  : t('reviewDoneShort')}
            </span>
          </>
        ) : mine ? (
          <span className={`text-sm ${mine.due ? 'font-semibold text-accent' : 'text-ink-2'}`}>
            {mine.due ? t('dueNow') : t('best', { score: mine.best.score, total: mine.best.total })}
          </span>
        ) : (
          <span className="text-sm text-ink-2">{t('checkYourself')}</span>
        )}
        {quiz.placeLabel ? (
          <span className="text-sm text-ink-2">
            <bdi>{quiz.placeLabel}</bdi>
          </span>
        ) : null}
      </span>
      <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
    </article>
  );
}
