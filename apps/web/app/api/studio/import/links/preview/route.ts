import { z } from 'zod';
import { json, readBody } from '@/server/http';
import { linkImport } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

/** Поле со ссылками: до 50 ссылок и до 100 строк (см. splitLinks) с запасом. */
const MAX_TEXT = 60_000;
const Input = z.object({ text: z.string().max(MAX_TEXT) });

/** Что найдётся по вставленным ссылкам — без изменений на сайте. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'import.manage');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input, MAX_TEXT + 100);
  if (!body.ok) return body.response;
  const r = await linkImport().preview(body.data.text);
  return r.ok ? json(r) : failure(r.error);
}
