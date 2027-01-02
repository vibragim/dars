import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { operator } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.strictObject({
  name: z.string().max(300),
  address: z.string().max(400),
  email: z.string().trim().max(254),
  registry: z.string().max(100),
});

/** Кто отвечает за персональные данные слушателей (преподаватель, администратор). */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'site.configure');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const { registry, ...rest } = body.data;
  const r = await operator().save(auth.user.userId, { ...rest, registry: registry.trim() || null });
  return r.ok ? json(r) : failure(r.error);
}
