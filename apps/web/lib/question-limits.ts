/**
 * Границы длины вопросов и ответов — общие для формы в браузере и для сервера.
 * Те же числа стоят в проверках базы (миграция вопросов, ADR 0018).
 */
export const QUESTION_MIN = 15;
export const QUESTION_MAX = 2000;
export const ANSWER_MAX = 20_000;
