/**
 * Подмена fetch для тестов сетевых модулей: ответ выбирается по адресу.
 * undefined из маршрута — «сеть недоступна» (fetch бросает TypeError).
 */
export type FakeReply = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** Задержка ответа, мс: для проверки параллельности. */
  delayMs?: number;
};

export function fakeFetch(route: (url: URL, init?: RequestInit) => FakeReply | undefined) {
  const calls: URL[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const r = route(url, init);
      if (r?.delayMs) await new Promise((resolve) => setTimeout(resolve, r.delayMs));
      if (!r) throw new TypeError('fetch failed');
      const body =
        typeof r.body === 'string' || r.body instanceof Uint8Array
          ? (r.body as BodyInit)
          : JSON.stringify(r.body);
      return new Response(body, { status: r.status, ...(r.headers ? { headers: r.headers } : {}) });
    } finally {
      inFlight -= 1;
    }
  }) as typeof fetch;
  // Object.assign скопировал бы значение геттера один раз, поэтому — defineProperty
  return Object.defineProperty(Object.assign(fn, { calls }), 'maxInFlight', {
    get: () => maxInFlight,
  }) as typeof fn & { calls: URL[]; readonly maxInFlight: number };
}
