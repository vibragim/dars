import { z } from 'zod';
import { json } from '@/server/http';
import { failure, studioGuard, uploadsOrUnavailable } from '@/server/studio-route';

const Id = z.uuid();

/** Какие части уже дошли — чтобы продолжить после обрыва. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const svc = uploadsOrUnavailable();
  if (!svc.ok) return svc.response;
  const id = Id.safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await svc.uploads.state(auth.user.userId, id.data);
  return r.ok ? json(r) : failure(r.error);
}

/** Отменить загрузку. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const svc = uploadsOrUnavailable();
  if (!svc.ok) return svc.response;
  const id = Id.safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await svc.uploads.abort(auth.user.userId, id.data);
  return r.ok ? json(r) : failure(r.error);
}
