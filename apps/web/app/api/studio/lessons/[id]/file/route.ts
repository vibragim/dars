import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { storage, studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({ assetId: z.uuid() });

/** Заменить аудиофайл урока, который ещё не на сайте (например, файл оказался битым). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await studio().replaceAudio(auth.user.userId, id.data, body.data.assetId);
  if (!r.ok) return failure(r.error);
  for (const key of r.oldKeys) {
    await storage()
      ?.delete(key)
      .catch((error: unknown) =>
        console.error(`[media] файл ${key} не удалён: ${(error as Error).name}`),
      );
  }
  return json({ ok: true });
}
