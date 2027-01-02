import { z } from 'zod';
import { PART_SIZE } from '@/server/media';
import { error, json } from '@/server/http';
import { failure, studioGuard, uploadsOrUnavailable } from '@/server/studio-route';

const Params = z.object({ id: z.uuid(), n: z.coerce.number().int().min(1).max(10_000) });

/** Читает тело не больше limit байт: огромный запрос не займёт память сервера. */
async function readLimited(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Одна часть файла (сырые байты). Повторная отправка той же части безопасна. */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string; n: string }> },
): Promise<Response> {
  const auth = await studioGuard(request);
  if (!auth.ok) return auth.response;
  const svc = uploadsOrUnavailable();
  if (!svc.ok) return svc.response;
  const p = Params.safeParse(await params);
  if (!p.success) return failure('bad_part');
  const body = await readLimited(request, PART_SIZE);
  if (!body) return error(413, 'payload_too_large');
  const r = await svc.uploads.putPart(auth.user.userId, p.data.id, p.data.n, body);
  return r.ok ? json(r) : failure(r.error);
}
