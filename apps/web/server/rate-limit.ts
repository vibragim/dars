/**
 * Ограничение частоты в памяти процесса: ключ → времена последних попыток.
 * Подходит для одного процесса сайта (как у нас); ключ — не личные данные, а
 * метка или HMAC. Старые ключи вычищаются, память не растёт.
 */
export function createLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return {
    /** true — можно; иначе через сколько секунд можно снова. */
    take(key: string): true | number {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((at) => t - at < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return Math.max(1, Math.ceil((recent[0]! + windowMs - t) / 1000));
      }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.every((at) => t - at >= windowMs)) hits.delete(k);
      }
      return true;
    },
    /** Вернуть последнюю попытку: из неё ничего не вышло. */
    refund(key: string): void {
      hits.get(key)?.pop();
    },
    /** Сколько ключей помнится (для проверки, что память не растёт). */
    size: () => hits.size,
  };
}
