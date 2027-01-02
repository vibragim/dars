import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { library, storage } from '@/server/services';
import { safeDecode } from '@/lib/format';
import { notFound, PLAYER_CHUNK, serveObject } from '@/server/serve-object';

/**
 * Звук урока. Отдаём через свой сервер: адрес и ключи хранилища наружу не
 * попадают, а снятый с публикации урок сразу перестаёт открываться.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const slug = safeDecode((await params).slug);
  const s = storage();
  if (!slug || !s) return notFound();

  let file = await library().audioFile(slug);
  if (!file) {
    // команда слушает черновик перед публикацией
    if (!isAllowed(await currentUser(), 'content.edit')) return notFound();
    file = await library().audioFile(slug, { preview: true });
    if (!file) return notFound();
  }

  const download = new URL(request.url).searchParams.get('download') === '1';
  const headers = {
    'Content-Type': 'audio/mp4',
    // Только в браузере слушателя и с перепроверкой: снятый с публикации урок
    // перестаёт открываться сразу. Черновик не кэшируется вовсе.
    'Cache-Control': file.published ? 'private, no-cache' : 'private, no-store',
    // slug — латиница, цифры и дефисы; кавычки и переводы строк в имя не попадут
    ...(download
      ? { 'Content-Disposition': `attachment; filename="${slug.replace(/[^\w.-]/g, '')}.m4a"` }
      : {}),
  };
  return serveObject(request, s, file.key, headers, download ? {} : { chunk: PLAYER_CHUNK });
}
