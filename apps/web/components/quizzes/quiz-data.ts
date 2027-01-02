import 'server-only';
import { placeLink } from '@/components/polls/poll-block';
import { formatLocale } from '@/i18n/messages';
import { calendarDay } from '@/lib/activity-form';
import type { QuizCard } from '@/server/quizzes';
import { getTextContext } from '@/server/site-config';
import type { QuizCardData } from './quiz-card';

/** Карточка теста для страницы: свои попытки и где ещё виден тест. */
export async function quizCardData(
  quiz: QuizCard,
  opts: { showPlace?: boolean } = {},
): Promise<QuizCardData> {
  const mine = quiz.mine;
  const locale = mine?.review.dueOn ? formatLocale((await getTextContext()).locale) : null;
  return {
    id: quiz.id,
    title: quiz.title,
    questionCount: quiz.questionCount,
    mine: mine
      ? {
          best: mine.best,
          last: { score: mine.last.score, total: mine.last.total },
          due: mine.due,
          // день срока посчитан по поясу сайта (ГГГГ-ММ-ДД): показываем ровно его
          nextOn:
            mine.review.dueOn && locale ? calendarDay(mine.review.dueOn, locale, false) : null,
        }
      : null,
    placeLabel: opts.showPlace === false ? null : ((await placeLink(quiz.place))?.label ?? null),
  };
}
