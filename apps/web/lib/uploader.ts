/**
 * Загрузка файла урока частями с докачкой. Работает на мобильном интернете:
 * каждая часть повторяется при сбое, после обрыва или перезагрузки страницы
 * загрузка того же файла продолжается с недостающих частей.
 */

import type { UploadPurpose } from '@/server/media';

export type UploadProgress = { sentBytes: number; totalBytes: number };
export type UploadResult = { ok: true; assetId: string } | { ok: false; error: string };

type Deps = {
  fetch: typeof fetch;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
};

const API = '/api/studio/uploads';
const PARALLEL = 2;
const MAX_TRIES = 8;

/** Один и тот же файл на этом устройстве — по имени, размеру и дате изменения. */
export const resumeKey = (
  f: Pick<File, 'name' | 'size' | 'lastModified'>,
  purpose: UploadPurpose = 'audio',
) =>
  `it:upload:${purpose === 'audio' ? '' : `${purpose}:`}${f.size}:${f.lastModified}:${f.name.slice(0, 100)}`;

class Fatal extends Error {}

/** Пауза между повторами; «Остановить» прерывает её сразу, а не через полминуты. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

async function call(deps: Deps, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await deps.fetch(url, { credentials: 'same-origin', ...init });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return data;
  const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
  // 4xx кроме 408/429 повтор не исправит
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
    throw new Fatal(code);
  }
  throw new Error(code);
}

async function withRetry<T>(deps: Deps, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (signal.aborted) throw new Fatal('aborted');
    try {
      return await fn();
    } catch (error) {
      if (error instanceof Fatal || attempt >= MAX_TRIES) throw error;
      await deps.sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)), signal); // 1, 2, 4 … 30 с
    }
  }
}

export async function uploadFile(
  file: File,
  opts: {
    signal: AbortSignal;
    onProgress: (p: UploadProgress) => void;
    purpose?: UploadPurpose;
  },
  deps: Deps = {
    fetch: (...a) => fetch(...a),
    storage: typeof window === 'undefined' ? null : window.localStorage,
    sleep: pause,
  },
): Promise<UploadResult> {
  if (file.size === 0) return { ok: false, error: 'empty' }; // сервер ответил бы общей ошибкой
  const purpose = opts.purpose ?? 'audio';
  const key = resumeKey(file, purpose);
  const json = { 'content-type': 'application/json' };
  try {
    let assetId = deps.storage?.getItem(key) ?? null;
    type State = { partSize: number; partCount: number; uploadedParts: number[]; status: string };
    let state: State | null = null;
    if (assetId) {
      try {
        state = (await withRetry(deps, opts.signal, () =>
          call(deps, `${API}/${assetId}`, { method: 'GET', signal: opts.signal }),
        )) as unknown as State;
        if (state?.status !== 'uploading') {
          // уже загружен целиком раньше: отдаём один раз, следующий выбор того же
          // файла (например, для другого урока) — новая загрузка
          deps.storage?.removeItem(key);
          if (state && state.status !== 'failed') return { ok: true, assetId };
          state = null;
        }
      } catch (error) {
        if (!(error instanceof Fatal) || error.message === 'aborted') throw error;
        state = null; // загрузка устарела или удалена — начнём заново
      }
    }
    if (!state) {
      const started = await withRetry(deps, opts.signal, () =>
        call(deps, API, {
          method: 'POST',
          headers: json,
          body: JSON.stringify({
            name: file.name,
            size: file.size,
            mime: file.type,
            ...(purpose === 'audio' ? {} : { purpose }),
          }),
          signal: opts.signal,
        }),
      );
      assetId = String(started.assetId);
      deps.storage?.setItem(key, assetId);
      state = {
        partSize: Number(started.partSize),
        partCount: Number(started.partCount),
        uploadedParts: [],
        status: 'uploading',
      };
    }

    const { partSize, partCount } = state;
    const done = new Set(state.uploadedParts);
    const sizeOf = (n: number) => Math.min(partSize, file.size - (n - 1) * partSize);
    let sent = [...done].reduce((s, n) => s + sizeOf(n), 0);
    opts.onProgress({ sentBytes: sent, totalBytes: file.size });

    const queue = Array.from({ length: partCount }, (_, i) => i + 1).filter((n) => !done.has(n));
    const worker = async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
        const part = n;
        const blob = file.slice((part - 1) * partSize, (part - 1) * partSize + sizeOf(part));
        let body: ArrayBuffer;
        try {
          // часть читается заранее: если файл перенесли, удалили или он ещё не скачан
          // из облака, браузер не сможет его прочитать, и повторы сети тут не помогут
          body = await blob.arrayBuffer();
        } catch {
          throw new Fatal('unreadable');
        }
        await withRetry(deps, opts.signal, async () =>
          call(deps, `${API}/${assetId}/parts/${part}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/octet-stream' },
            body,
            signal: opts.signal,
          }),
        );
        sent += sizeOf(part);
        opts.onProgress({ sentBytes: sent, totalBytes: file.size });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));

    await withRetry(deps, opts.signal, () =>
      call(deps, `${API}/${assetId}/complete`, { method: 'POST', signal: opts.signal }),
    );
    deps.storage?.removeItem(key);
    return { ok: true, assetId: assetId! };
  } catch (error) {
    if (opts.signal.aborted) return { ok: false, error: 'aborted' };
    return { ok: false, error: error instanceof Error ? error.message : 'generic' };
  }
}
