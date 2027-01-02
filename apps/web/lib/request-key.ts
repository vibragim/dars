import { tabStorage } from './draft-store';

/**
 * Ключ формы (ADR 0022): браузер придумывает id новой записи сам и шлёт его с
 * каждой попыткой. Ответ потерялся по дороге — повтор вернёт уже созданное, а не
 * создаст второе. Лежит в этой вкладке рядом с черновиком и переживает обновление
 * страницы; после успеха и «Начать заново» его забывают.
 */
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'it:key:';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** UUID v4. crypto.randomUUID есть только на https и localhost. */
export function newKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** Ключ этой формы: прежний, а если его нет — новый. */
export function requestKey(form: string, store: Store = tabStorage): string {
  const kept = store.getItem(PREFIX + form);
  if (kept && UUID.test(kept)) return kept;
  const key = newKey();
  store.setItem(PREFIX + form, key);
  return key;
}

/** Забыть все ключи этой вкладки: вышли из аккаунта, дальше здесь другой человек. */
export function dropAllKeys(): void {
  try {
    const store = window.sessionStorage;
    for (const name of Object.keys(store)) if (name.startsWith(PREFIX)) store.removeItem(name);
  } catch {
    // хранилище закрыто: ключей там и нет
  }
}

export const dropKey = (form: string, store: Store = tabStorage): void =>
  store.removeItem(PREFIX + form);
