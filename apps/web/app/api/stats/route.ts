import { z } from 'zod';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { clientIp, json, readBody } from '@/server/http';
import { createOncePerHour } from '@/server/lesson-stats';
import { networkOf } from '@/server/network';
import { lessonStats } from '@/server/services';

const Input = z.object({ slug: z.string().min(1).max(200), event: z.enum(['start', 'finish']) });
const once = createOncePerHour();

/** Урок начали или дослушали. Считается и у гостей; кто это был, не записывается. */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const body = await readBody(request, Input, 1024);
  if (!body.ok) return body.response;
  const { slug, event } = body.data;
  if (once(`${networkOf(clientIp(request))} ${event} ${slug}`))
    await lessonStats().record(slug, event);
  return json({ ok: true });
}
