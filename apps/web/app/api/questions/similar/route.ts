import { z } from 'zod';
import { cutText } from '@it/shared';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { createLimiter } from '@/server/rate-limit';
import { questions } from '@/server/services';

const Input = z.object({ text: z.string().max(8000) });

/** Форма спрашивает не чаще раза в 500 мс; 30 в минуту — с запасом на быстрый набор. */
const limiter = createLimiter(30, 60_000);

/**
 * «Возможно, ответ уже есть»: до 3 опубликованных ответов на похожий вопрос.
 * Текст — в теле POST, а не в адресе: адреса попадают в журналы сервера.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('question.ask');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const body = await readBody(request, Input, 20_000);
  if (!body.ok) return body.response;
  if (limiter.take(auth.user.userId) !== true) return error(429, 'too_many');
  const items = await questions().similar(body.data.text);
  return json({
    ok: true,
    items: items.map((a) => ({
      number: a.number,
      questionText: cutText(a.questionText, 300),
      topic: a.topic,
    })),
  });
}
