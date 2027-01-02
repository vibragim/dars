import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { details, FormKey } from '@/server/poll-quiz-input';
import { studio } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Input = z.object({
  title: z.string().max(300),
  kind: z.enum(['playlist', 'audio_series']),
  key: FormKey,
});

/** Свой плейлист или аудиосерия. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const r = await studio().createPlaylist(
    { userId: auth.user.userId, canPublish: isAllowed(auth.user, 'content.publish') },
    { ...body.data, key: body.data.key?.toLowerCase() },
  );
  if (r.ok) return json(r, { status: 201 });
  const { code, extra } = details(r);
  return failure(code, extra);
}
