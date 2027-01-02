import { slugify } from '@it/db';
import { pickText } from '@it/shared';
import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { DOCUMENT_EXT, DOCUMENT_MIME } from '@/lib/document-kind';
import { contentDisposition, notFound, serveObject } from '@/server/serve-object';
import { library, storage } from '@/server/services';
import { getTextContext } from '@/server/site-config';

/**
 * Материал урока или плейлиста (PDF, Word). Слушателю — только подтверждённый
 * преподавателем файл видимого урока или плейлиста; команде — и неподтверждённый
 * (проверить перед подтверждением). PDF открывается в браузере, Word скачивается.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const id = z.uuid().safeParse((await params).id);
  const s = storage();
  if (!id.success || !s) return notFound();

  let file = await library().attachmentFile(id.data);
  if (!file) {
    if (!isAllowed(await currentUser(), 'content.edit')) return notFound();
    file = await library().attachmentFile(id.data, { preview: true });
    if (!file) return notFound();
  }

  const ctx = await getTextContext();
  const title = pickText(file.title, ctx.locale, ctx.main);
  const ext = DOCUMENT_EXT[file.kind];
  const download =
    file.kind === 'document' || new URL(request.url).searchParams.get('download') === '1';
  return serveObject(request, s, file.key, {
    // тип — по проверенному содержимому, а не по тому, что прислал браузер при загрузке
    'Content-Type': DOCUMENT_MIME[file.kind],
    'Content-Disposition': contentDisposition(
      download ? 'attachment' : 'inline',
      title,
      ext,
      slugify(title),
    ),
    // как у звука: снятое с публикации перестаёт открываться сразу, черновик не кэшируется
    'Cache-Control': file.published ? 'private, no-cache' : 'private, no-store',
    // Word браузер не показывает; если всё же попробует — без скриптов и форм
    ...(file.kind === 'document' ? { 'Content-Security-Policy': 'sandbox' } : {}),
  });
}
