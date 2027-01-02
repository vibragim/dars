import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { MAX_PLAYLIST_ITEMS } from '@/server/playlist-editor';
import { playlistEditor } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Add = z.object({ lessons: z.array(z.uuid()).min(1).max(100) });
const Remove = z.object({ lesson: z.uuid() });
/** position — место, которое урок занимал: его вернул DELETE. */
const Restore = z.object({ lesson: z.uuid(), position: z.int().min(0).max(1_000_000_000) });
const ids = z.array(z.uuid()).max(MAX_PLAYLIST_ITEMS);
/** order — новый порядок, base — тот, что человек видел, когда начал переставлять. */
const Order = z.object({ order: ids, base: ids });
/** Порядок большого плейлиста: два списка по 39 символов на урок. */
const ORDER_BODY = MAX_PLAYLIST_ITEMS * 40 * 2;

type Props = { params: Promise<{ id: string }> };

async function open<T extends z.ZodType>(
  request: Request,
  { params }: Props,
  schema: T,
  max?: number,
) {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return { ok: false, response: failure('not_found') } as const;
  const body = await readBody(request, schema, max);
  if (!body.ok) return body;
  return { ok: true, userId: auth.user.userId, id: id.data, data: body.data } as const;
}

/** Добавить готовые уроки в конец плейлиста. */
export async function POST(request: Request, props: Props): Promise<Response> {
  const r = await open(request, props, Add);
  if (!r.ok) return r.response;
  const done = await playlistEditor().addItems(r.userId, r.id, r.data.lessons);
  return done.ok ? json(done) : failure(done.error);
}

/** Убрать урок из плейлиста (сам урок остаётся). */
export async function DELETE(request: Request, props: Props): Promise<Response> {
  const r = await open(request, props, Remove);
  if (!r.ok) return r.response;
  const done = await playlistEditor().removeItem(r.userId, r.id, r.data.lesson);
  return done.ok ? json(done) : failure(done.error);
}

/** Вернуть урок, который только что убрали, на прежнее место. */
export async function PATCH(request: Request, props: Props): Promise<Response> {
  const r = await open(request, props, Restore);
  if (!r.ok) return r.response;
  const { lesson, position } = r.data;
  const done = await playlistEditor().restoreItem(r.userId, r.id, lesson, position);
  return done.ok ? json(done) : failure(done.error);
}

/** Новый порядок уроков целиком. */
export async function PUT(request: Request, props: Props): Promise<Response> {
  const r = await open(request, props, Order, ORDER_BODY);
  if (!r.ok) return r.response;
  const done = await playlistEditor().reorder(r.userId, r.id, r.data.order, r.data.base);
  return done.ok ? json(done) : failure(done.error);
}
