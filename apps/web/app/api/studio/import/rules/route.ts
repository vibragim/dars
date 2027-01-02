import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { youtubeSync } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({
  playlist: z.string().max(500),
  collectionId: z.uuid().nullable(),
  title: z.string().max(300).optional(),
  numbering: z.enum(['release', 'title']),
  numberTemplate: z.string().max(200).nullable().optional(),
  publishMode: z.enum(['publish', 'draft']),
});

/** Создать правило «всё новое из плейлиста YouTube — в этот плейлист сайта». */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const actor = {
    userId: auth.user.userId,
    canPublish: isAllowed(auth.user, 'content.publish'),
  };
  const r = await youtubeSync().createRule(actor, body.data);
  return r.ok ? json(r, { status: 201 }) : failure(r.error);
}
