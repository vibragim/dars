import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { readLimited } from '@/server/fetch-limited';
import { json } from '@/server/http';
import { COVER } from '@/server/cover-file';
import { playlistEditor } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

type Props = { params: Promise<{ id: string }> };

async function save(request: Request, { params }: Props, remove: boolean): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  let bytes: Uint8Array | null = null;
  if (!remove) {
    if (request.headers.get('content-type') !== 'image/jpeg') return failure('bad_cover');
    // размер считаем при чтении: заголовку Content-Length не доверяем
    bytes = await readLimited(new Response(request.body), COVER.maxBytes);
    if (!bytes) return failure('bad_cover');
  }
  const actor = { userId: auth.user.userId, canPublish: isAllowed(auth.user, 'content.publish') };
  const r = await playlistEditor().setCover(actor, id.data, bytes);
  return r.ok ? json(r) : failure(r.error);
}

/** Обложка плейлиста: JPEG 960×540, который подготовил браузер. */
export const POST = (request: Request, props: Props) => save(request, props, false);
/** Убрать свою обложку: снова будет картинка первого урока. */
export const DELETE = (request: Request, props: Props) => save(request, props, true);
