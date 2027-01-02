import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../test/memory-storage';
import { coverKey, coverStore } from './cover-store';
import { createThumbnailProxy, imageType, youtubeThumbnailProxy } from './thumbnails';

/** Тело ответа, которое считает, сколько из него прочитали. */
function countingBody(total: number, chunk = 64 * 1024) {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent >= total) return controller.close();
        const size = Math.min(chunk, total - sent);
        sent += size;
        controller.enqueue(new Uint8Array(size));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, read: () => sent };
}

/** Байты, которые начинаются как JPEG. */
function jpegBytes(size = 10) {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}
const jpeg = (bytes = 10) =>
  new Response(jpegBytes(bytes), { headers: { 'content-type': 'image/jpeg' } });

describe('прокси обложек YouTube', () => {
  it('отдаёт обложку известного ролика и кэширует её', async () => {
    const fetch = vi.fn(async (url: string) => (void url, jpeg()));
    const get = youtubeThumbnailProxy({
      fetch: fetch as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
    });
    expect(await get('abcdefghijk')).toMatchObject({ type: 'image/jpeg' });
    await get('abcdefghijk');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  });

  it('не ходит наружу за неизвестным или неверным id', async () => {
    const fetch = vi.fn(async () => jpeg());
    const get = youtubeThumbnailProxy({
      fetch: fetch as unknown as typeof globalThis.fetch,
      isKnown: async () => false,
    });
    expect(await get('abcdefghijk')).toBeNull();
    expect(await get('../../x')).toBeNull();
    expect(await get('abcdefghijk/../x')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('отказывается от не-картинок, слишком больших ответов и ошибок сети', async () => {
    const cases = [
      async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
      async () => new Response('<html>', { headers: { 'content-type': 'image/jpeg' } }),
      async () => jpeg(600 * 1024),
      async () => new Response(null, { status: 404 }),
      async () => {
        throw new Error('network');
      },
    ];
    for (const impl of cases) {
      const get = youtubeThumbnailProxy({ fetch: vi.fn(impl), isKnown: async () => true });
      expect(await get('abcdefghijk')).toBeNull();
    }
  });

  it('ограничивает размер кэша', async () => {
    const fetch = vi.fn(async () => jpeg());
    const get = youtubeThumbnailProxy({
      fetch: fetch as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
      maxEntries: 2,
    });
    await get('aaaaaaaaaaa');
    await get('bbbbbbbbbbb');
    await get('ccccccccccc'); // вытесняет aaaa…
    await get('aaaaaaaaaaa');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('снятый с публикации ролик перестаёт отдаваться сразу, даже из кэша', async () => {
    let known = true;
    const get = youtubeThumbnailProxy({
      fetch: vi.fn(async () => jpeg()) as unknown as typeof globalThis.fetch,
      isKnown: async () => known,
    });
    expect(await get('abcdefghijk')).not.toBeNull();
    known = false;
    expect(await get('abcdefghijk')).toBeNull();
  });

  it('одновременные запросы — одно обращение наружу; неудача запоминается на 5 минут', async () => {
    let t = 0;
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const get = youtubeThumbnailProxy({
      fetch: fetch as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
      now: () => t,
    });
    await Promise.all([get('abcdefghijk'), get('abcdefghijk'), get('abcdefghijk')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await get('abcdefghijk');
    expect(fetch).toHaveBeenCalledTimes(1);
    t = 6 * 60_000;
    await get('abcdefghijk');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('не читает тело, если заявленный размер больше лимита', async () => {
    const body = countingBody(10 * 1024 * 1024);
    const response = new Response(body.stream, {
      headers: { 'content-type': 'image/jpeg', 'content-length': String(10 * 1024 * 1024) },
    });
    const get = youtubeThumbnailProxy({
      fetch: vi.fn(async () => response) as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
    });
    expect(await get('abcdefghijk')).toBeNull();
    expect(body.read()).toBe(0);
  });

  it('без Content-Length читает не дальше лимита', async () => {
    const body = countingBody(10 * 1024 * 1024);
    const get = youtubeThumbnailProxy({
      fetch: vi.fn(
        async () => new Response(body.stream, { headers: { 'content-type': 'image/jpeg' } }),
      ) as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
    });
    expect(await get('abcdefghijk')).toBeNull();
    expect(body.read()).toBeLessThanOrEqual(512 * 1024 + 64 * 1024);
  });
});

describe('прокси обложек Rutube и VK', () => {
  const RT = '0123456789abcdef0123456789abcdef';

  it('берёт адрес картинки из базы и не ходит наружу без него', async () => {
    const fetch = vi.fn(async (url: string) => (void url, jpeg()));
    const upstream = vi.fn(async (id: string) =>
      id === RT ? 'https://pic.rutubelist.ru/video/ab/cd.jpg' : null,
    );
    const get = createThumbnailProxy({
      fetch: fetch as unknown as typeof globalThis.fetch,
      upstream,
      validKey: /^[0-9a-f]{32}$/,
      maxBytes: 1024 * 1024,
    });
    expect(await get(RT)).toMatchObject({ type: 'image/jpeg' });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://pic.rutubelist.ru/video/ab/cd.jpg');
    expect(await get('f'.repeat(32))).toBeNull();
    expect(await get('../etc/passwd')).toBeNull();
    expect(upstream).not.toHaveBeenCalledWith('../etc/passwd');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('свой предел размера картинки', async () => {
    const make = (maxBytes: number) =>
      createThumbnailProxy({
        fetch: vi.fn(async () => jpeg(700 * 1024)) as unknown as typeof globalThis.fetch,
        upstream: async () => 'https://pic.rutubelist.ru/a.jpg',
        validKey: /^[0-9a-f]{32}$/,
        maxBytes,
      });
    expect(await make(512 * 1024)(RT)).toBeNull();
    expect(await make(1024 * 1024)(RT)).not.toBeNull();
  });
});

describe('обложки в хранилище сайта', () => {
  const ID = 'abcdefghijk';
  const offline = () =>
    vi.fn(async () => {
      throw new Error('ECONNRESET');
    }) as unknown as typeof globalThis.fetch;

  it('скачанная обложка переживает перезапуск, даже если площадка больше не отвечает', async () => {
    const storage = createMemoryStorage();
    const online = youtubeThumbnailProxy({
      fetch: vi.fn(async () => jpeg()) as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
      store: coverStore(storage, 'youtube'),
    });
    expect(await online(ID)).not.toBeNull();
    await vi.waitFor(() => expect(storage.objects.has(coverKey('youtube', ID))).toBe(true));

    const fetch = offline();
    const restarted = youtubeThumbnailProxy({
      fetch,
      isKnown: async () => true,
      store: coverStore(storage, 'youtube'),
    });
    const thumb = await restarted(ID);
    expect(thumb).toEqual({ body: jpegBytes().buffer, type: 'image/jpeg' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('снятый с публикации ролик не отдаётся и из хранилища', async () => {
    const storage = createMemoryStorage();
    await storage.put(coverKey('youtube', ID), jpegBytes(), 'image/jpeg');
    const get = youtubeThumbnailProxy({
      fetch: offline(),
      isKnown: async () => false,
      store: coverStore(storage, 'youtube'),
    });
    expect(await get(ID)).toBeNull();
  });

  it('сбой хранилища не мешает взять картинку у площадки', async () => {
    const broken = async () => {
      throw new Error('s3');
    };
    const get = youtubeThumbnailProxy({
      fetch: vi.fn(async () => jpeg()) as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
      store: { get: broken, put: broken },
    });
    expect(await get(ID)).not.toBeNull();
  });

  it('хранилище молчит: обложка с площадки, а следующие его уже не ждут', async () => {
    let clock = 0;
    const ask = vi.fn(() => new Promise<never>(() => {}));
    const get = youtubeThumbnailProxy({
      fetch: (async () => jpeg()) as unknown as typeof globalThis.fetch,
      isKnown: async () => true,
      store: { get: ask, put: async () => {} },
      storeWaitMs: 20,
      now: () => clock,
    });
    expect(await get('abcdefghijk')).toMatchObject({ type: 'image/jpeg' });
    expect(await get('bbbbbbbbbbb')).toMatchObject({ type: 'image/jpeg' });
    expect(ask).toHaveBeenCalledTimes(1);
    clock = 60_000; // пауза прошла — спрашиваем снова
    expect(await get('ccccccccccc')).toMatchObject({ type: 'image/jpeg' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('площадка недоступна, а хранилище медленное: дожидаемся его и промах не запоминаем', async () => {
    const thumb = { body: jpegBytes().buffer, type: 'image/jpeg' };
    let answer: () => Promise<typeof thumb> = () =>
      new Promise((resolve) => setTimeout(() => resolve(thumb), 60));
    const get = youtubeThumbnailProxy({
      fetch: (async () => Promise.reject(new Error('нет связи'))) as typeof globalThis.fetch,
      isKnown: async () => true,
      store: { get: () => answer(), put: async () => {} },
      storeWaitMs: 20,
      storeLastWaitMs: 200,
    });
    expect(await get('abcdefghijk')).toEqual(thumb);
    // и пока идёт пауза после молчания
    expect(await get('bbbbbbbbbbb')).toEqual(thumb);
    answer = () => new Promise(() => {});
    expect(await get('ccccccccccc')).toBe('later');
    answer = () => Promise.reject(new Error('500'));
    expect(await get('ccccccccccc')).toBe('later');
    answer = async () => thumb;
    expect(await get('ccccccccccc')).toEqual(thumb);
  });

  it('файл не картинка или больше предела из хранилища не отдаётся', async () => {
    const storage = createMemoryStorage();
    const store = coverStore(storage, 'youtube');
    storage.objects.set(coverKey('youtube', ID), new TextEncoder().encode('<html>'));
    expect(await store.get(ID)).toBeNull();
    storage.objects.set(coverKey('youtube', ID), jpegBytes(600 * 1024));
    expect(await store.get(ID)).toBeNull();
  });

  it('вид картинки — по первым байтам', () => {
    const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(imageType(jpegBytes())).toBe('image/jpeg');
    expect(imageType(bytes('\x89PNG\r\n'))).toBe('image/png');
    expect(imageType(bytes('RIFF1234WEBP'))).toBe('image/webp');
    expect(imageType(bytes('<svg'))).toBeNull();
    expect(imageType(new Uint8Array())).toBeNull();
  });
});
