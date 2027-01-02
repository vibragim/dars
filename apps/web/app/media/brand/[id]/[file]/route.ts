import { parseBrandPath } from '@/server/brand-logo';
import { storage } from '@/server/services';

/** Логотип и иконки, загруженные в кабинете. Адрес меняется с каждым логотипом. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; file: string }> },
): Promise<Response> {
  const { id, file } = await params;
  const key = parseBrandPath(id, file);
  const object = key ? await storage()?.get(key) : null;
  if (!object) return new Response(null, { status: 404 });
  return new Response(object.body, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    },
  });
}
