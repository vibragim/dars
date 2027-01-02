import { z } from 'zod';
import { requirePermission } from '@/server/auth/guard';
import { rejectCrossSite } from '@/server/auth/route-helpers';
import { error, json, readBody } from '@/server/http';
import { pollActor, type VoteResult } from '@/server/polls';
import { polls } from '@/server/services';

const Input = z.object({ optionIds: z.array(z.uuid()).min(1).max(10) });

const STATUS: Record<Extract<VoteResult, { ok: false }>['error'], number> = {
  forbidden: 403,
  module_off: 404,
  not_found: 404,
  closed: 409,
  bad_choice: 400,
  too_many: 429,
};

/**
 * Голос в опросе (poll.vote, ADR 0019): первый или новый выбор. В ответе —
 * опрос с итогами; ни метки голосующего, ни чьих-то голосов.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = rejectCrossSite(request);
  if (denied) return denied;
  const auth = await requirePermission('poll.vote');
  if (!auth.ok) return auth.response;
  if (!auth.user) return error(401, 'unauthorized');
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return error(404, 'not_found');
  const body = await readBody(request, Input, 2000);
  if (!body.ok) return body.response;
  const r = await polls().vote(pollActor(auth.user), id.data, body.data.optionIds);
  if (r.ok) return json({ ok: true, poll: r.poll });
  if (r.error === 'too_many') {
    return json(
      { ok: false, error: r.error, retryAfterSec: r.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(r.retryAfterSec) } },
    );
  }
  return error(STATUS[r.error], r.error);
}
