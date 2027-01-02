import { safeDecode } from '@/lib/format';
import { podcastResponse } from '@/server/podcast-feed';

/** Лента подкаста одной серии: /feeds/s/<slug>.xml */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  const file = safeDecode((await params).file);
  if (!file?.endsWith('.xml')) return new Response('Not found', { status: 404 });
  return podcastResponse(file.slice(0, -4));
}
