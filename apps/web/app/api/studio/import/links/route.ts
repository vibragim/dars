import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { linkImport } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';
import { MAX_ENTRIES } from '@/server/video-links';

const Input = z.object({
  // лишние ссылки отклонит сервис (too_many) — понятной ошибкой, а не invalid_input
  items: z
    .array(z.object({ link: z.string().max(2000), title: z.string().max(300).optional() }))
    .max(MAX_ENTRIES),
  // ошибки из проверки: только в журнал (сервер проверит их заново)
  report: z
    .array(z.string().max(2000))
    .max(MAX_ENTRIES * 2)
    .optional(),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('videos') }),
    z.object({ kind: z.literal('playlist'), collectionId: z.uuid() }),
  ]),
});

/** Добавить черновики из ссылок. Сервер заново проверяет каждую ссылку. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, 65_536);
  if (!body.ok) return body.response;
  const r = await linkImport().run({ userId: auth.user.userId }, body.data);
  return r.ok ? json(r, { status: 201 }) : failure(r.error);
}
