/**
 * Пределы опроса и теста — одни и те же для формы в кабинете и для сервиса
 * (а база проверяет их ещё раз, миграция 0013).
 */
export const POLL_LIMITS = {
  question: 300,
  option: 200,
  minOptions: 2,
  maxOptions: 10,
  /** На сколько дней вперёд можно поставить срок. */
  maxDays: 366,
} as const;

export const QUIZ_LIMITS = {
  title: 200,
  intro: 2000,
  questions: 50,
  question: 1000,
  explanation: 2000,
  minOptions: 2,
  maxOptions: 6,
  option: 300,
} as const;
