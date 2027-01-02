/**
 * Запрос к внешнему сервису (YouTube, Rutube, VK) с защитами: тайм-аут на весь
 * запрос, перенаправления — только если разрешены и только на указанные сайты,
 * ответ не больше заданного размера (байты считаются при чтении, заголовку
 * Content-Length не доверяем). Адрес собирает вызывающий код из проверенных
 * id — сюда не попадает то, что вставил человек.
 */

export type Fetched = {
  /** 0 — ответа нет: сеть, тайм-аут, перенаправление, слишком большой ответ. */
  status: number;
  body: string;
  contentType: string;
};

export type FetchLimitedOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  accept?: string;
  /**
   * Сайты (вместе с поддоменами), на которые можно перейти по перенаправлению:
   * только https, без логина и другого порта, не больше трёх переходов. Без
   * этого списка перенаправление — «нет ответа».
   */
  redirectHosts?: readonly string[];
};

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const NO_ANSWER: Fetched = { status: 0, body: '', contentType: '' };

/** Тело ответа или запроса, но не больше maxBytes; null — больше (чтение обрывается сразу). */
export async function readLimited(
  response: Pick<Response, 'headers' | 'body'>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Кодировка из Content-Type: страницы VK бывают в windows-1251, остальное — UTF-8. */
function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase();
  const label = charset === 'windows-1251' || charset === 'cp1251' ? 'windows-1251' : 'utf-8';
  return new TextDecoder(label).decode(bytes);
}

/** Куда ведёт перенаправление, если туда можно; иначе null. */
function redirectTarget(
  location: string | null,
  from: string,
  hosts: readonly string[],
): string | null {
  if (!location) return null;
  try {
    const url = new URL(location, from);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    return hosts.some((h) => host === h || host.endsWith(`.${h}`)) ? url.toString() : null;
  } catch {
    return null;
  }
}

const isRedirect = (status: number) => status >= 300 && status < 400 && status !== 304;

export async function fetchLimited(
  fetchFn: typeof fetch,
  url: string,
  opts: FetchLimitedOptions = {},
): Promise<Fetched> {
  try {
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
    let target = url;
    for (let hop = 0; ; hop++) {
      const response = await fetchFn(target, {
        signal,
        redirect: opts.redirectHosts ? 'manual' : 'error',
        headers: { accept: opts.accept ?? '*/*' },
      });
      if (isRedirect(response.status)) {
        await response.body?.cancel();
        const next = opts.redirectHosts
          ? redirectTarget(response.headers.get('location'), target, opts.redirectHosts)
          : null;
        if (!next || hop >= MAX_REDIRECTS) return NO_ANSWER;
        target = next;
        continue;
      }
      const contentType = response.headers.get('content-type') ?? '';
      const bytes = await readLimited(response, opts.maxBytes ?? DEFAULT_MAX_BYTES);
      if (bytes === null) return { ...NO_ANSWER, contentType };
      return { status: response.status, body: decode(bytes, contentType), contentType };
    }
  } catch {
    return NO_ANSWER;
  }
}
