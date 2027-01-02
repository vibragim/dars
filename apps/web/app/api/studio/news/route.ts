import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { NewsBody } from '@/server/news-input';
import { newsActor } from '@/server/news-posts';
import { details, FormKey } from '@/server/poll-quiz-input';
import { newsPosts } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ post: NewsBody, publish: z.boolean(), notify: z.boolean(), key: FormKey });

/**
 * Новое объявление или анонс эфира (announcement.publish: teacher, editor,
 * assistant). Сообщить подписчикам сразу — только преподаватель (notify.broadcast),
 * это проверяет сервис.
 */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'announcement.publish');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 30_000);
  if (!body.ok) return body.response;
  const r = await newsPosts().create(newsActor(auth.user), body.data.post, {
    publish: body.data.publish,
    notify: body.data.notify,
    key: body.data.key?.toLowerCase(),
  });
  if (r.ok) return json({ ok: true, id: r.id, recipients: r.recipients });
  const { code, extra } = details(r);
  return failure(code, extra);
}
