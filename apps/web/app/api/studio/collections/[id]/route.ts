import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { playlistEditor, trash } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const text = z.object({ title: z.string().max(5000), description: z.string().max(50_000) });
const Input = z.object({
  title: z.string().max(300),
  description: z.string().max(5000),
  /** Что было в форме при открытии — чтобы не затереть чужую правку. */
  base: text,
});

type Props = { params: Promise<{ id: string }> };

/** Название и описание плейлиста; открытый слушателям меняет только преподаватель. */
export async function PATCH(request: Request, { params }: Props): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const actor = { userId: auth.user.userId, canPublish: isAllowed(auth.user, 'content.publish') };
  const r = await playlistEditor().update(actor, id.data, body.data);
  if (r.ok) return json(r);
  return failure(r.error, r.error === 'changed_elsewhere' ? { current: r.current } : {});
}

/** Плейлист — в корзину (только преподаватель); уроки остаются. */
export async function DELETE(request: Request, { params }: Props): Promise<Response> {
  const auth = await studioGuard(request, 'content.trash');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await trash().trashPlaylist(auth.user.userId, id.data);
  return r.ok ? json(r) : failure(r.error);
}
