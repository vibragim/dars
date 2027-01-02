/** Правила чтения PDF в уроке (ADR 0028): чистые функции, отдельно от экрана. */

/** Файл, который можно читать рядом с плеером. */
export type ReadableFile = { id: string; title: string; href: string; sizeBytes: number };

export const ZOOM = { min: 1, max: 5, step: 1.25 } as const;

/** Масштаб в пределах; 1 — страница по ширине окна. */
export const clampZoom = (zoom: number): number =>
  Number.isFinite(zoom) ? Math.min(ZOOM.max, Math.max(ZOOM.min, zoom)) : ZOOM.min;

/**
 * Предел точек на одну страницу. iOS выделяет на все холсты вкладки около
 * 16 млн точек и при переполнении отдаёт пустые; рядом живут 3–4 страницы.
 */
export const MAX_PIXELS = 5_000_000;

/** Сколько точек экрана на CSS-пиксель рисовать: чётко, но не больше предела. */
export function outputScale(width: number, height: number, dpr: number): number {
  const area = width * height;
  if (!(area > 0)) return 1;
  return Math.min(Math.max(1, dpr || 1), Math.sqrt(MAX_PIXELS / area));
}

/** Место чтения: страница (с 1) и доля её высоты у верхнего края окна. */
export type ReadingPlace = { page: number; part: number };

/** Номер страницы, на которую пришлась высота y; tops — верх каждой страницы по порядку. */
export function pageAt(tops: readonly number[], y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** Введённый номер страницы: целое в пределах книги; не число — null. */
export function parsePageNumber(raw: string, pages: number): number | null {
  const digits = raw.trim();
  if (!/^\d{1,6}$/.test(digits)) return null;
  return Math.min(pages, Math.max(1, Number(digits)));
}

const KEY = 'it:read';
const KEEP = 50;
type Stored = Array<[id: string, page: number, part: number]>;

function readAll(): Stored {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter(
          (r): r is Stored[number] =>
            Array.isArray(r) &&
            typeof r[0] === 'string' &&
            Number.isInteger(r[1]) &&
            r[1] >= 1 &&
            typeof r[2] === 'number' &&
            r[2] >= 0 &&
            r[2] <= 1,
        )
      : [];
  } catch {
    return [];
  }
}

/** Где остановились в этом файле на этом устройстве. */
export function savedPlace(id: string): ReadingPlace | null {
  const row = readAll().find((r) => r[0] === id);
  return row ? { page: row[1], part: row[2] } : null;
}

/** Запомнить место; храним последние 50 файлов. */
export function savePlace(id: string, { page, part }: ReadingPlace): void {
  try {
    const rest = readAll().filter((r) => r[0] !== id);
    const clean = Math.round(Math.min(1, Math.max(0, part)) * 1000) / 1000;
    window.localStorage.setItem(KEY, JSON.stringify([[id, page, clean], ...rest].slice(0, KEEP)));
  } catch {
    // без хранилища место просто не запомнится
  }
}

const RETRY_MS = [500, 1500, 4000];

/**
 * Загрузка файла кусками: книгу в сотни мегабайт открываем сразу, скачивая
 * только нужные страницы. Обрыв связи — несколько повторов, потом onStall
 * (экран предложит «Повторить»), и retry() просит недостающее заново.
 */
export function createRangeLoader(opts: {
  href: string;
  deliver: (begin: number, chunk: Uint8Array) => void;
  onStall: (stalled: boolean) => void;
  fetcher?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}) {
  const fetcher = opts.fetcher ?? ((...args) => fetch(...args));
  const wait = opts.wait ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const abort = new AbortController();
  const missing = new Map<number, number>();

  async function request(begin: number, end: number): Promise<void> {
    for (let attempt = 0; !abort.signal.aborted; attempt++) {
      try {
        const response = await fetcher(opts.href, {
          headers: { Range: `bytes=${begin}-${end - 1}` },
          credentials: 'same-origin',
          signal: abort.signal,
        });
        // 200 — сервер прислал весь файл вместо куска: данные легли бы не на своё место
        if (response.status !== 206) throw new Error(`range: ${response.status}`);
        const chunk = new Uint8Array(await response.arrayBuffer());
        if (chunk.length !== end - begin) throw new Error('range: short');
        if (abort.signal.aborted) return;
        missing.delete(begin);
        opts.deliver(begin, chunk);
        return;
      } catch {
        if (abort.signal.aborted) return;
        const delay = RETRY_MS[attempt];
        if (delay === undefined) {
          missing.set(begin, end);
          opts.onStall(true);
          return;
        }
        await wait(delay);
      }
    }
  }

  return {
    request,
    retry(): void {
      const again = [...missing];
      missing.clear();
      opts.onStall(false);
      for (const [begin, end] of again) void request(begin, end);
    },
    abort: () => abort.abort(),
  };
}
