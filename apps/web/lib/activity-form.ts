import type { PickedPlace } from '@/components/studio/place-picker';

/**
 * Формы опроса и теста в кабинете: то, что вводит человек, до проверки
 * сервисом. Здесь, а не в файлах мастеров: страницы сервера собирают из этого
 * начальное состояние, а из модуля «use client» сервер функций не вызывает.
 */
export type PollForm = {
  question: string;
  options: string[];
  multiple: boolean;
  place: PickedPlace | null;
  /** Последний день голосования (ГГГГ-ММ-ДД); пусто — пока не завершат. */
  closesOn: string;
};

/**
 * id — у сохранённого теста: по ним правятся тексты опубликованного (вопрос
 * и вариант на своём месте, ADR 0019). У нового вопроса и варианта id нет.
 */
export type QuizFormOption = { id?: string; text: string; correct: boolean };
export type QuizFormQuestion = {
  id?: string;
  text: string;
  explanation: string;
  options: QuizFormOption[];
};

export type QuizForm = {
  title: string;
  intro: string;
  questions: QuizFormQuestion[];
  place: PickedPlace | null;
};

/**
 * Новый вопрос теста: два пустых варианта. Верный отмечает автор сам: заранее
 * отмеченный первый вариант легко пропустить, и верным станет случайный.
 */
export const emptyQuestion = (): QuizFormQuestion => ({
  text: '',
  explanation: '',
  options: [
    { text: '', correct: false },
    { text: '', correct: false },
  ],
});

/** «31 декабря 2026 г.» (или «31 декабря») из ГГГГ-ММ-ДД: день без времени и без пояса. */
export const calendarDay = (date: string, locale: string, withYear = true): string =>
  new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(withYear ? { year: 'numeric' as const } : {}),
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
