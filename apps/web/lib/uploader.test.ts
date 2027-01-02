import { describe, expect, it } from 'vitest';
import { pause, resumeKey, uploadFile } from './uploader';

/** Поддельный сервер загрузок: тот же API, части в памяти, сбои по заказу. */
function fakeServer(opts: {
  partSize: number;
  failTimes?: Record<number, number>;
  status?: number;
  /** Состояние загрузки, которое сервер уже знает (файл собрали раньше). */
  existing?: string;
}) {
  const parts = new Map<number, number>();
  let count = 0;
  let completed = false;
  const fails = { ...(opts.failTimes ?? {}) };
  const calls: string[] = [];
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const bodies: unknown[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    calls.push(`${method} ${url}`);
    if (method === 'POST' && url === '/api/studio/uploads') {
      bodies.push(JSON.parse(init.body as string));
      const { size } = JSON.parse(init.body as string);
      count = Math.ceil(size / opts.partSize);
      return reply(201, { ok: true, assetId: 'a1', partSize: opts.partSize, partCount: count });
    }
    const part = url.match(/parts\/(\d+)$/);
    if (part) {
      const n = Number(part[1]);
      if ((fails[n] ?? 0) > 0) {
        fails[n]!--;
        return reply(opts.status ?? 503, { ok: false, error: 'unavailable' });
      }
      const body = init.body as Blob | ArrayBuffer;
      parts.set(n, body instanceof Blob ? body.size : body.byteLength);
      return reply(200, { ok: true });
    }
    if (url.endsWith('/complete')) {
      completed = parts.size === count;
      return completed
        ? reply(200, { ok: true })
        : reply(409, { ok: false, error: 'missing_parts' });
    }
    if (method === 'GET') {
      return reply(200, {
        ok: true,
        status: opts.existing ?? (completed ? 'uploaded' : 'uploading'),
        partSize: opts.partSize,
        partCount: count,
        uploadedParts: [...parts.keys()],
      });
    }
    return reply(404, { ok: false, error: 'not_found' });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, parts, calls, bodies, isCompleted: () => completed };
}

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const file = (size: number) => new File([new Uint8Array(size)], 'урок.mp3', { lastModified: 1 });
const noSleep = async () => {};

describe('загрузка с докачкой', () => {
  it('отправляет все части и завершает; прогресс доходит до 100 %', async () => {
    const server = fakeServer({ partSize: 4 });
    const progress: number[] = [];
    const r = await uploadFile(
      file(10),
      { signal: new AbortController().signal, onProgress: (p) => progress.push(p.sentBytes) },
      { fetch: server.fetch, storage: memory(), sleep: noSleep },
    );
    expect(r).toEqual({ ok: true, assetId: 'a1' });
    expect([...server.parts.entries()].sort()).toEqual([
      [1, 4],
      [2, 4],
      [3, 2],
    ]);
    expect(progress.at(-1)).toBe(10);
  });

  it('пустой файл: понятный ответ сразу, на сервер ничего не уходит', async () => {
    const server = fakeServer({ partSize: 10 });
    const r = await uploadFile(
      file(0),
      { signal: new AbortController().signal, onProgress: () => {} },
      { fetch: server.fetch, storage: memory(), sleep: async () => {} },
    );
    expect(r).toEqual({ ok: false, error: 'empty' });
    expect(server.calls).toEqual([]);
  });

  it('временный сбой части повторяется', async () => {
    const server = fakeServer({ partSize: 4, failTimes: { 2: 3 } });
    const r = await uploadFile(
      file(10),
      { signal: new AbortController().signal, onProgress: () => {} },
      { fetch: server.fetch, storage: memory(), sleep: noSleep },
    );
    expect(r.ok).toBe(true);
    expect(server.calls.filter((c) => c.endsWith('parts/2'))).toHaveLength(4);
  });

  it('после обрыва тот же файл продолжается с недостающих частей', async () => {
    const server = fakeServer({ partSize: 4, failTimes: { 3: 100 } });
    const store = memory();
    const first = await uploadFile(
      file(10),
      { signal: new AbortController().signal, onProgress: () => {} },
      { fetch: server.fetch, storage: store, sleep: noSleep },
    );
    expect(first.ok).toBe(false);
    expect(store.m.get(resumeKey(file(10)))).toBe('a1');

    server.calls.length = 0;
    // сеть вернулась: часть 3 теперь проходит
    const fixed = { fetch: server.fetch };
    const second = await uploadFile(
      file(10),
      { signal: new AbortController().signal, onProgress: () => {} },
      {
        fetch: (async (url: string, init: RequestInit) =>
          url.endsWith('parts/3')
            ? (server.parts.set(3, 2), new Response('{"ok":true}', { status: 200 }))
            : fixed.fetch(url, init)) as unknown as typeof fetch,
        storage: store,
        sleep: noSleep,
      },
    );
    expect(second.ok).toBe(true);
    expect(server.calls.some((c) => c.endsWith('parts/1'))).toBe(false); // уже дошли
    expect(server.calls.some((c) => c.endsWith('parts/2'))).toBe(false);
    expect(store.m.size).toBe(0);
  });

  it('ошибку, которую повтор не исправит, сообщает сразу', async () => {
    const server = fakeServer({ partSize: 4, failTimes: { 1: 1 }, status: 403 });
    const r = await uploadFile(
      file(10),
      { signal: new AbortController().signal, onProgress: () => {} },
      { fetch: server.fetch, storage: memory(), sleep: noSleep },
    );
    expect(r).toEqual({ ok: false, error: 'unavailable' });
    expect(server.calls.filter((c) => c.endsWith('parts/1'))).toHaveLength(1);
  });

  it('отмена останавливает загрузку', async () => {
    const server = fakeServer({ partSize: 4 });
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await uploadFile(
      file(10),
      { signal: ctrl.signal, onProgress: () => {} },
      { fetch: server.fetch, storage: memory(), sleep: noSleep },
    );
    expect(r).toEqual({ ok: false, error: 'aborted' });
  });

  it('«Остановить» во время паузы между повторами срабатывает сразу', async () => {
    const server = fakeServer({ partSize: 4, failTimes: { 1: 100 } });
    const ctrl = new AbortController();
    const started = Date.now();
    const r = await uploadFile(
      file(10),
      { signal: ctrl.signal, onProgress: () => {} },
      {
        fetch: server.fetch,
        storage: memory(),
        // первая пауза — 1 с; нажали «Остановить», пока она идёт
        sleep: (ms, signal) => {
          setTimeout(() => ctrl.abort(), 20);
          return pause(ms, signal);
        },
      },
    );
    expect(r).toEqual({ ok: false, error: 'aborted' });
    expect(Date.now() - started).toBeLessThan(900);
  });

  it('пауза без отмены длится сколько задано', async () => {
    const started = Date.now();
    await pause(50, new AbortController().signal);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });

  it('файл, который браузер не может прочитать (перенесли, удалили), — ошибка сразу, без повторов', async () => {
    const server = fakeServer({ partSize: 4 });
    const gone = file(10);
    gone.slice = () =>
      ({
        size: 4,
        arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')),
      }) as unknown as Blob;
    let slept = 0;
    const r = await uploadFile(
      gone,
      { signal: new AbortController().signal, onProgress: () => {} },
      { fetch: server.fetch, storage: memory(), sleep: async () => void slept++ },
    );
    expect(r).toEqual({ ok: false, error: 'unreadable' });
    expect(server.calls.some((c) => c.includes('/parts/'))).toBe(false);
    expect(slept).toBe(0);
  });

  it('файл, собранный раньше, не загружается снова, и ключ докачки стирается', async () => {
    // страницу закрыли после сборки, но до того, как ключ стёрся
    const server = fakeServer({ partSize: 4, existing: 'ready' });
    const store = memory();
    const f = file(10);
    store.setItem(resumeKey(f, 'document'), 'a1');
    const r = await uploadFile(
      f,
      { signal: new AbortController().signal, onProgress: () => {}, purpose: 'document' },
      { fetch: server.fetch, storage: store, sleep: noSleep },
    );
    expect(r).toEqual({ ok: true, assetId: 'a1' });
    expect(server.calls).toEqual(['GET /api/studio/uploads/a1']);
    // тот же файл к другому уроку — уже новая загрузка, а не прикреплённый файл
    expect(store.m.has(resumeKey(f, 'document'))).toBe(false);
  });

  it('материал (PDF, Word) загружается с пометкой и докачивается отдельно от звука', async () => {
    const server = fakeServer({ partSize: 4, failTimes: { 2: 100 } });
    const store = memory();
    const doc = new File([new Uint8Array(10)], 'урок.mp3', { lastModified: 1 });
    const r = await uploadFile(
      doc,
      { signal: new AbortController().signal, onProgress: () => {}, purpose: 'document' },
      { fetch: server.fetch, storage: store, sleep: noSleep },
    );
    expect(r.ok).toBe(false);
    expect(server.bodies).toEqual([{ name: 'урок.mp3', size: 10, mime: '', purpose: 'document' }]);
    // тот же файл как звук урока не подхватит чужую незавершённую загрузку
    expect(store.m.has(resumeKey(doc, 'document'))).toBe(true);
    expect(store.m.has(resumeKey(doc))).toBe(false);
    expect(resumeKey(doc)).toBe('it:upload:10:1:урок.mp3'); // ключ звука прежний
  });
});
