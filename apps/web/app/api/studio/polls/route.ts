import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { details, FormKey, PollBody } from '@/server/poll-quiz-input';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ poll: PollBody, publish: z.boolean(), key: FormKey });

/**
 * Новый опрос. Черновик — poll.create (teacher, editor, assistant); сразу
 * опубликовать — poll.publish (teacher, editor), это проверяет сервис.
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'poll.create');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 30_000);
  if (!body.ok) return body.response;
  const r = await polls().create(pollActor(auth.user), body.data.poll, {
    publish: body.data.publish,
    key: body.data.key?.toLowerCase(),
  });
  if (r.ok) return json({ ok: true, id: r.id });
  const { code, extra } = details(r);
  return failure(code, extra);
}
