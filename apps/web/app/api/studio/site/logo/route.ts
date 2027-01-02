import { BRAND_FILE_NAMES, type BrandFile } from '@/lib/site-assets';
import { MAX_LOGO_FILE, storeLogo } from '@/server/brand-logo';
import { readLimited } from '@/server/fetch-limited';
import { error, json } from '@/server/http';
import { siteEditor, storage } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const MAX_BODY = BRAND_FILE_NAMES.length * MAX_LOGO_FILE + 16_384;

/** Новый логотип: набор квадратных PNG, которые подготовил браузер. */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'site.configure');
  if (!auth.ok) return auth.response;
  const s = storage();
  if (!s) return error(503, 'storage_not_configured');
  const type = request.headers.get('content-type') ?? '';
  if (!type.startsWith('multipart/form-data')) return failure('bad_logo');
  // размер считаем при чтении: заголовку Content-Length не доверяем
  const bytes = await readLimited(
    new Response(request.body, { headers: request.headers }),
    MAX_BODY,
  );
  if (!bytes) return failure('too_large');
  let form: FormData;
  try {
    form = await new Response(bytes as BodyInit, { headers: { 'content-type': type } }).formData();
  } catch {
    return failure('bad_logo');
  }
  const files = {} as Record<BrandFile, Uint8Array>;
  for (const name of BRAND_FILE_NAMES) {
    const file = form.get(name);
    if (!(file instanceof Blob)) return failure('bad_logo');
    files[name] = new Uint8Array(await file.arrayBuffer());
  }
  const stored = await storeLogo(s, files);
  if (!stored.ok) return failure(stored.error);
  const r = await siteEditor().save(auth.user.userId, { assets: stored.assets });
  return r.ok ? json(r) : failure(r.error);
}
