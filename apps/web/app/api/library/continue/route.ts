import { z } from 'zod';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { clientIp, error, json, readBody } from '@/server/http';
import type { Listened } from '@/server/library';
import { networkOf } from '@/server/network';
import { createLimiter } from '@/server/rate-limit';
import { library } from '@/server/services';
import { getHomeBlock } from '@/server/site-config';

/** Адрес урока: slugify и хвост из id ролика YouTube (буквы, цифры, «-», «_»). */
const SLUG = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * История гостя: на устройстве хранится до 300 записей (lib/progress-store).
 * Битые записи не ломают запрос, а пропускаются: на устройстве могут остаться
 * записи уроков, которых уже нет, или записи старого формата. Размер тела
 * ограничен (64 КБ), лишние записи сверх 300 отбрасываются.
 */
const Input = z.object({ history: z.array(z.unknown()) });
const Entry = z.object({ slug: z.string().regex(SLUG), done: z.boolean() });
const MAX = 300;
/**
 * Открыт без входа и обходится базе дорого, поэтому предел — по сети, с запасом: за
 * одним адресом бывает и мечеть с общим Wi-Fi. Счёт — только в памяти процесса.
 */
const limiter = createLimiter(120, 60_000);

/**
 * «Продолжить» у гостя: история прослушивания хранится на его устройстве и
 * приходит в теле запроса, а не в адресе — адреса попадают в журналы сервера.
 * history — сначала самые свежие записи (дослушанные или от 10 с). Ответ —
 * карточки «где остановился» (см. resumeFrom), не больше, чем задано в
 * конструкторе Главной.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  if (limiter.take(networkOf(clientIp(request))) !== true) return error(429, 'too_many');
  const body = await readBody(request, Input, 65_536);
  if (!body.ok) return body.response;
  const seen = new Set<string>();
  const history: Listened[] = [];
  for (const raw of body.data.history) {
    const entry = Entry.safeParse(raw);
    if (!entry.success || seen.has(entry.data.slug)) continue;
    seen.add(entry.data.slug);
    history.push({ slug: entry.data.slug, completed: entry.data.done, positionSec: 0 });
    if (history.length === MAX) break;
  }
  const block = history.length > 0 ? await getHomeBlock('continue') : null;
  if (!block) return json({ ok: true, items: [] });
  return json({ ok: true, items: await library().resume(history, block.itemLimit) });
}
