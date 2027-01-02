import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { createLimiter } from '@/server/rate-limit';
import { progress } from '@/server/services';

/** Последний момент, который умеет Date: дальше — Invalid Date и ошибка базы. */
const MAX_DATE_MS = 8.64e15;
const Slug = z.string().min(1).max(200);
const Input = z.object({
  entries: z
    .array(
      z.object({
        slug: Slug,
        positionSec: z.number().finite().min(0),
        durationSec: z.number().finite().positive().nullish(),
        completed: z.boolean().optional(),
        /** Время события на устройстве, мс с 1970 года. */
        at: z.number().int().positive().max(MAX_DATE_MS),
      }),
    )
    .min(1)
    .max(100),
});

/**
 * Плеер пишет место раз в 15 с, при паузе и уходе со страницы; после входа история
 * уходит пачками. Предел — с запасом на несколько вкладок и устройств.
 */
const limiter = createLimiter(120, 60_000);

/** Сохранить позиции просмотра (с текущего урока или все с устройства после входа). */
export async function POST(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('progress.sync');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  if (limiter.take(auth.user.userId) !== true) return error(429, 'too_many');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const saved = await progress().save(
    auth.user.userId,
    body.data.entries.map((e) => ({
      slug: e.slug,
      positionSec: e.positionSec,
      durationSec: e.durationSec,
      completed: e.completed,
      clientUpdatedAt: new Date(e.at),
    })),
  );
  return json({ ok: true, saved });
}

/** Снять с урока отметку «Просмотрено». */
export async function DELETE(request: Request): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('progress.sync');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  if (limiter.take(auth.user.userId) !== true) return error(429, 'too_many');
  const body = await readBody(request, z.object({ slug: Slug }), 1024);
  if (!body.ok) return body.response;
  await progress().forget(auth.user.userId, body.data.slug);
  return json({ ok: true });
}
