/**
 * Обложки роликов YouTube, Rutube и VK через наш сервер: браузер слушателя не
 * обращается к CDN площадок (правило «без внешних CDN»), а мы отдаём картинку
 * с кэшем. Прокси не открытый: только опубликованные ролики из нашей базы, и
 * это проверяется на каждый запрос (снятый с публикации ролик сразу пропадает).
 * Картинка ищется в памяти процесса (LRU), потом в хранилище сайта и только
 * затем у площадки; скачанная остаётся в хранилище (ADR 0024).
 */
import { readLimited } from './fetch-limited';

export const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
/** Обложки Rutube и VK крупнее, чем hqdefault у YouTube. */
export const MAX_COVER_BYTES = {
  youtube: 512 * 1024,
  rutube: 1024 * 1024,
  vk: 1024 * 1024,
};
export type CoverSource = keyof typeof MAX_COVER_BYTES;
const MISS_TTL_MS = 5 * 60_000;
/** Сколько ждём хранилище и сколько потом его не спрашиваем: площадка ответит быстрее. */
const STORE_WAIT_MS = 2_500;
const STORE_PAUSE_MS = 30_000;
/** Площадка не ответила: хранилище — последняя надежда, ждём его дольше. */
const STORE_LAST_WAIT_MS = 20_000;

/** Картинки сейчас не достать, но она может быть: не запоминаем и не кэшируем. */
export const LATER = 'later' as const;

export type Thumbnail = { body: ArrayBuffer; type: string };

/** Где обложки лежат постоянно. Сбой хранилища не мешает взять картинку у площадки. */
export type ThumbnailStore = {
  get(key: string): Promise<Thumbnail | null>;
  put(key: string, thumb: Thumbnail): Promise<void>;
};

export const youtubeCoverUrl = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

/** Вид картинки по первым байтам: заявленному типу не доверяем. */
export function imageType(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Скачать картинку у площадки; null — не картинка, слишком большая или нет связи. */
export async function downloadThumbnail(
  url: string,
  deps: { fetch: typeof fetch; maxBytes: number; timeoutMs?: number },
): Promise<Thumbnail | null> {
  try {
    const response = await deps.fetch(url, {
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
      redirect: 'error',
    });
    const declared = response.headers.get('content-type') ?? '';
    if (!response.ok || !/^image\/(jpeg|webp|png)$/.test(declared)) {
      await response.body?.cancel();
      return null;
    }
    // байты считаются при чтении: без Content-Length тело не дочитывается за лимит
    const bytes = await readLimited(response, deps.maxBytes);
    const type = bytes && imageType(bytes);
    if (!type) return null;
    return { body: new Uint8Array(bytes).buffer, type };
  } catch {
    return null;
  }
}

export function createThumbnailProxy(deps: {
  fetch: typeof fetch;
  /**
   * Адрес картинки у площадки для опубликованного ролика с этим id; null —
   * такого ролика среди опубликованных нет, наружу не ходим.
   */
  upstream: (key: string) => Promise<string | null>;
  /** Какой вид у id ролика: остальное отбрасывается до обращения к базе. */
  validKey: RegExp;
  /** Постоянное хранилище; без него (разработка без S3) — только память. */
  store?: ThumbnailStore | null;
  maxBytes: number;
  maxEntries?: number;
  timeoutMs?: number;
  storeWaitMs?: number;
  storeLastWaitMs?: number;
  now?: () => number;
}) {
  const cache = new Map<string, Thumbnail>();
  const misses = new Map<string, number>(); // id → до какого момента не пробовать снова
  const inflight = new Map<string, Promise<Thumbnail | null | typeof LATER>>();
  const max = deps.maxEntries ?? 500;
  const now = deps.now ?? Date.now;

  let storeAskAfter = 0;

  /**
   * Картинка из хранилища, но не дольше ms. null — её там нет, LATER — хранилище
   * молчит или сломалось: есть ли картинка, неизвестно.
   */
  async function within(
    asked: Promise<Thumbnail | null>,
    ms: number,
    onSilence?: () => void,
  ): Promise<Thumbnail | null | typeof LATER> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof LATER>((resolve) => {
      timer = setTimeout(() => {
        onSilence?.();
        resolve(LATER);
      }, ms);
    });
    try {
      return await Promise.race([asked.catch(() => LATER), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function load(key: string, url: string): Promise<Thumbnail | null | typeof LATER> {
    const { store } = deps;
    let asked: Promise<Thumbnail | null> | undefined;
    let stored: Thumbnail | null | typeof LATER = store ? LATER : null;
    if (store && now() >= storeAskAfter) {
      asked = store.get(key);
      stored = await within(asked, deps.storeWaitMs ?? STORE_WAIT_MS, () => {
        // молчит — следующие обложки сначала спрашиваем у площадки
        storeAskAfter = now() + STORE_PAUSE_MS;
      });
    }
    if (stored && stored !== LATER) return stored;
    const thumb = await downloadThumbnail(url, deps);
    if (thumb) {
      // ответ слушателю запись не ждёт; не записалось — попробуем при следующем скачивании
      void store?.put(key, thumb).catch(() => undefined);
      return thumb;
    }
    // площадка недоступна (как с сервера показа): медленное хранилище лучше, чем ничего
    return stored === LATER && store
      ? within(asked ?? store.get(key), deps.storeLastWaitMs ?? STORE_LAST_WAIT_MS)
      : null;
  }

  return async function get(key: string): Promise<Thumbnail | null | typeof LATER> {
    if (!deps.validKey.test(key)) return null;
    const url = await deps.upstream(key);
    if (!url) return null;

    const hit = cache.get(key);
    if (hit) {
      cache.delete(key); // освежаем позицию в LRU
      cache.set(key, hit);
      return hit;
    }
    if ((misses.get(key) ?? 0) > now()) return null;

    // Одновременные запросы одной обложки — одно обращение к хранилищу и наружу.
    let pending = inflight.get(key);
    if (!pending) {
      pending = load(key, url).finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    const thumb = await pending;
    if (thumb === LATER) return LATER;
    if (!thumb) {
      misses.set(key, now() + MISS_TTL_MS);
      if (misses.size > max) misses.delete(misses.keys().next().value!);
      return null;
    }
    misses.delete(key);
    cache.set(key, thumb);
    if (cache.size > max) cache.delete(cache.keys().next().value!);
    return thumb;
  };
}

/** Обложки YouTube: адрес картинки строится по id ролика. */
export function youtubeThumbnailProxy(deps: {
  fetch: typeof fetch;
  isKnown: (videoId: string) => Promise<boolean>;
  store?: ThumbnailStore | null;
  maxEntries?: number;
  timeoutMs?: number;
  storeWaitMs?: number;
  storeLastWaitMs?: number;
  now?: () => number;
}) {
  const { isKnown, ...rest } = deps;
  return createThumbnailProxy({
    ...rest,
    maxBytes: MAX_COVER_BYTES.youtube,
    validKey: YOUTUBE_ID,
    upstream: async (id) => ((await isKnown(id)) ? youtubeCoverUrl(id) : null),
  });
}
