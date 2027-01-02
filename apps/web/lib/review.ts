import { addDays, dateIn, dayStart } from './zone-time';

/**
 * Повторение теста: на следующий день, через 7 и через 30 дней (ТЗ, раздел 5).
 * Срок — календарный день по поясу сайта, а не точный час: повтор в любое
 * время этого дня засчитывается, и слушатель видит ту же дату, что считает
 * сервер. Шаг засчитывает первое прохождение и каждое повторение не раньше
 * дня срока, а следующий срок отсчитывается от засчитанного повторения;
 * ранний повтор срок не сдвигает. После третьего повторения напоминать
 * больше не о чем.
 */
export const REVIEW_DAYS = [1, 7, 30] as const;

export type ReviewPlan = {
  /** Засчитано: первое прохождение и повторения, от 0 до 4. */
  done: number;
  /** С какого момента повтор засчитывается: начало дня срока; null — повторять нечего. */
  due: Date | null;
  /** День срока, ГГГГ-ММ-ДД по поясу сайта, — его и показываем. */
  dueOn: string | null;
};

export function reviewPlan(attempts: readonly Date[], zone: string): ReviewPlan {
  let done = 0;
  let due: Date | null = null;
  let dueOn: string | null = null;
  for (const at of [...attempts].sort((a, b) => a.getTime() - b.getTime())) {
    if (done > 0 && (due === null || at.getTime() < due.getTime())) continue;
    done += 1;
    const days = REVIEW_DAYS[done - 1];
    dueOn = days === undefined ? null : addDays(dateIn(zone, at), days);
    due = dueOn === null ? null : dayStart(zone, dueOn);
  }
  return { done, due, dueOn };
}

/** Пора повторить: наступил день срока. */
export const reviewDue = (plan: ReviewPlan, now: Date): boolean =>
  plan.due !== null && plan.due.getTime() <= now.getTime();
