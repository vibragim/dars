import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { lessonsVersion } from '@/server/lesson-version';
import { studio, trash } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/**
 * Со страницы списка — не больше страницы; «всё готовое» — с версией набора, который
 * был, когда открыли экран. Показывают только те версии уроков, что видели (ADR 0025).
 */
const Input = z.union([
  z.object({
    action: z.literal('publish'),
    lessons: z
      .array(z.object({ id: z.uuid(), seen: z.string().max(64) }))
      .min(1)
      .max(100),
  }),
  z.object({
    action: z.enum(['unpublish', 'trash']),
    lessons: z.array(z.uuid()).min(1).max(100),
  }),
  z.object({ action: z.literal('publish_ready'), seen: z.string().max(64) }),
]);

/**
 * Одно действие над несколькими уроками (только преподаватель). Каждый урок —
 * отдельной записью в журнале; если один не получился, остальные выполняются,
 * а в ответе видно, с какими не вышло и какие из них изменили, пока их смотрели.
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'content.publish');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const { userId } = auth.user;
  const input = body.data;
  const run = new Map<string, () => Promise<{ ok: true } | { ok: false; error: string }>>();
  if (input.action === 'publish_ready' || input.action === 'publish') {
    const lessons = input.action === 'publish' ? input.lessons : await studio().readyDrafts();
    // пока человек читал вопрос, черновики добавили, убрали или изменили: этого он не видел
    if (input.action === 'publish_ready' && lessonsVersion(lessons) !== input.seen) {
      return failure('count_changed', { count: lessons.length });
    }
    for (const { id, seen } of lessons) run.set(id, () => studio().publish(userId, id, seen));
  } else {
    for (const id of input.lessons) {
      run.set(id, () =>
        input.action === 'trash'
          ? trash().trashLesson({ userId, scope: 'all' }, id)
          : studio().unpublish(userId, id),
      );
    }
  }
  const failed: string[] = [];
  const changed: string[] = [];
  for (const [id, act] of run) {
    const r = await act();
    if (r.ok) continue;
    failed.push(id);
    if (r.error === 'changed') changed.push(id);
  }
  return json({ ok: true, done: run.size - failed.length, failed, changed });
}
