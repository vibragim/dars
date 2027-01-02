import { thumbnailResponse, thumbnails } from '@/server/thumbnail-route';

/** Обложка ролика Rutube через наш сервер. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return thumbnailResponse(await thumbnails('rutube')(id));
}
