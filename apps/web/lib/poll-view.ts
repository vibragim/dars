import { postDay } from './news-view';

/**
 * Опрос и тест так, как их получает браузер: даты — строками. Один вид и у
 * страницы (сервер), и у ответа /api/polls/[id] после голоса.
 */
export type PollJson = {
  id: string;
  question: string;
  multiple: boolean;
  open: boolean;
  closesAt: string | null;
  voters: number;
  results: boolean;
  options: Array<{ id: string; text: string; votes: number | null }>;
  mine: string[] | null;
};

type PollLike = Omit<PollJson, 'closesAt'> & { closesAt: Date | null };

/** Только то, что нужно карточке: без места и служебных полей. */
export const toPollJson = (p: PollLike): PollJson => ({
  id: p.id,
  question: p.question,
  multiple: p.multiple,
  open: p.open,
  closesAt: p.closesAt ? p.closesAt.toISOString() : null,
  voters: p.voters,
  results: p.results,
  options: p.options.map((o) => ({ id: o.id, text: o.text, votes: o.votes })),
  mine: p.mine,
});

/** Доля голосов за вариант, целыми процентами; без голосов — 0. */
export const share = (votes: number, voters: number): number =>
  // сначала умножение: 29 / 200 * 100 в дробях даёт 14,499… и округлилось бы вниз
  voters > 0 ? Math.round((votes * 100) / voters) : 0;

export type QuizQuestionJson = {
  id: string;
  text: string;
  multiple: boolean;
  options: Array<{ id: string; text: string }>;
};

export type QuizResultJson = {
  score: number;
  total: number;
  questions: Array<{
    id: string;
    text: string;
    explanation: string | null;
    options: Array<{ id: string; text: string }>;
    chosen: string[];
    correctIds: string[];
    right: boolean;
  }>;
  /** dueOn — день повторения (ГГГГ-ММ-ДД по поясу сайта): его и показываем. */
  review: { done: number; due: string | null; dueOn: string | null };
};

/**
 * Последний день голосования: срок — полночь после него, поэтому день
 * считается на миллисекунду раньше, в поясе сайта. Не этот год — с годом.
 */
export function lastDay(
  closesAt: Date | string,
  zone: string,
  locale: string,
  now = new Date(),
): string {
  return postDay(new Date(new Date(closesAt).getTime() - 1), zone, locale, now);
}
