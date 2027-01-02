import { z } from 'zod';
import { storage } from '@/server/services';

/** Обложка плейлиста из кабинета. У новой обложки новый адрес, поэтому кэш вечный. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const id = z.uuid().safeParse((await params).id);
  const object = id.success ? await storage()?.get(`covers/${id.data}.jpg`) : null;
  if (!object) return new Response(null, { status: 404 });
  return new Response(object.body, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    },
  });
}
