import 'server-only';
import { coverStore } from './cover-store';
import { RUTUBE_ID, VK_VIDEO_ID } from './library';
import { library, storage } from './services';
import {
  createThumbnailProxy,
  LATER,
  MAX_COVER_BYTES,
  youtubeThumbnailProxy,
  type CoverSource,
  type Thumbnail,
} from './thumbnails';

type Proxy = ReturnType<typeof createThumbnailProxy>;

/** Прокси обложек — по одному на площадку и на процесс (переживает HMR в dev). */
const globalForThumbs = globalThis as unknown as {
  __itThumbProxies?: Partial<Record<CoverSource, Proxy>>;
};

export function thumbnails(kind: CoverSource): Proxy {
  const all = (globalForThumbs.__itThumbProxies ??= {});
  if (all[kind]) return all[kind];
  const s = storage();
  const store = s && coverStore(s, kind);
  all[kind] =
    kind === 'youtube'
      ? youtubeThumbnailProxy({ fetch, store, isKnown: (id) => library().hasYoutubeVideo(id) })
      : createThumbnailProxy({
          fetch,
          store,
          validKey: kind === 'rutube' ? RUTUBE_ID : VK_VIDEO_ID,
          maxBytes: MAX_COVER_BYTES[kind],
          upstream: (id) => library().externalThumbnail(kind, id),
        });
  return all[kind];
}

export function thumbnailResponse(thumb: Thumbnail | null | typeof LATER): Response {
  if (thumb === LATER) {
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!thumb) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=300' } });
  }
  return new Response(thumb.body, {
    headers: {
      'Content-Type': thumb.type,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
