import type { ObjectStorage } from './storage';
import {
  imageType,
  MAX_COVER_BYTES,
  type CoverSource,
  type Thumbnail,
  type ThumbnailStore,
} from './thumbnails';

export const COVERS_PREFIX = 'video-covers/';

/** Где в хранилище лежит обложка ролика; id проверяет вызывающий код. */
export const coverKey = (source: CoverSource, id: string) => `${COVERS_PREFIX}${source}/${id}`;

/** Обложки роликов одной площадки в хранилище файлов сайта (ADR 0024). */
export function coverStore(storage: ObjectStorage, source: CoverSource): ThumbnailStore {
  return {
    async get(id): Promise<Thumbnail | null> {
      const object = await storage.get(coverKey(source, id));
      if (!object) return null;
      if (object.size > MAX_COVER_BYTES[source]) {
        await object.body.cancel();
        return null;
      }
      const body = await new Response(object.body).arrayBuffer();
      // тип — по байтам: после восстановления из копии хранилище его не помнит
      const type = imageType(new Uint8Array(body));
      return type ? { body, type } : null;
    },
    put: (id, thumb) => storage.put(coverKey(source, id), new Uint8Array(thumb.body), thumb.type),
  };
}
