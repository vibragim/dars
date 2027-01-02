import { z } from 'zod';

/**
 * Тела запросов кабинета для опросов и тестов. Пределы здесь — с запасом на
 * пробелы и переносы: точные проверяет сервис (POLL_LIMITS, QUIZ_LIMITS).
 */

const Place = z.object({ kind: z.enum(['lesson', 'playlist']), id: z.uuid() }).nullable();

export const PollBody = z.object({
  question: z.string().max(2000),
  options: z.array(z.string().max(1000)).max(20),
  multiple: z.boolean(),
  place: Place,
  /** Последний день голосования, ГГГГ-ММ-ДД по времени сайта. */
  closesOn: z.string().max(10).nullable(),
});

/** id вопросов и вариантов — у формы правки опубликованного теста. */
export const QuizBody = z.object({
  title: z.string().max(1000),
  intro: z.string().max(8000).nullable(),
  place: Place,
  questions: z
    .array(
      z.object({
        id: z.uuid().optional(),
        text: z.string().max(4000),
        explanation: z.string().max(8000).nullable(),
        options: z
          .array(
            z.object({ id: z.uuid().optional(), text: z.string().max(1500), correct: z.boolean() }),
          )
          .max(12),
      }),
    )
    .max(60),
});

/** Ключ формы: повтор после обрыва связи вернёт уже созданное, а не создаст второе (ADR 0022). */
export const FormKey = z.uuid().optional();

/**
 * Правка с publish: true — сохранить и сразу опубликовать (одной транзакцией).
 * seen — версия, с которой открыли форму: чужую правку она не затрёт.
 */
export const WithPublish = z.object({
  publish: z.boolean().optional(),
  seen: z.iso.datetime().optional(),
});
export const seenAt = (seen: string | undefined) => (seen ? new Date(seen) : undefined);

/** Тело с вопросами теста: 50 вопросов по 1000 знаков, пояснения и варианты. */
export const QUIZ_BODY_CHARS = 400_000;

/** Отказ сервиса с подробностями для формы: какое поле, какой вопрос и вариант. */
export function details<T extends { ok: false; error: string }>(
  r: T,
): { code: T['error']; extra: Record<string, unknown> } {
  const extra: Record<string, unknown> = { ...r };
  delete extra.ok;
  delete extra.error;
  return { code: r.error, extra };
}
