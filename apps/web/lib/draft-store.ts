/**
 * Черновик формы на случай, если со страницы ушли, не сохранив. Лежит только в
 * этой вкладке браузера (sessionStorage): на общем компьютере текст не увидит
 * следующий человек. Хранится и то, с чего начинали правку (base), — иначе
 * старый черновик молча затёр бы то, что сохранили после него.
 */
export type Draft<T> = { value: T; base: T };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PREFIX = 'it:draft:';

/** Пустое поле и поле, которого не было, — одно и то же. */
const text = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (v === '' ? undefined : v));
export const same = (a: unknown, b: unknown) => text(a) === text(b);

/** Поля те же и того же вида, что у формы: старую или чужую запись не берём. */
function fits<T extends Record<string, unknown>>(raw: unknown, like: T): raw is T {
  if (typeof raw !== 'object' || raw === null) return false;
  const obj = raw as Record<string, unknown>;
  return Object.keys(like).every((k) => typeof obj[k] === typeof like[k]);
}

/**
 * sessionStorage этой вкладки. В браузере его можно запретить, и тогда бросает
 * уже само обращение к нему (SecurityError), а на сервере окна нет вовсе:
 * тогда черновика просто нет, форма работает без него.
 */
export const tabStorage: Store = {
  getItem: (key) => {
    try {
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      // закрыто или переполнено
    }
  },
  removeItem: (key) => {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // нечего убирать
    }
  },
};

export function readDraft<T extends Record<string, unknown>>(
  store: Store,
  key: string,
  saved: T,
): Draft<T> | null {
  try {
    const raw = JSON.parse(store.getItem(PREFIX + key) ?? 'null') as Partial<Draft<unknown>> | null;
    if (!raw || !fits(raw.value, saved) || !fits(raw.base, saved)) return null;
    // всё уже сохранено — напоминать не о чем
    return same(raw.value, saved) ? null : { value: raw.value, base: raw.base };
  } catch {
    return null;
  }
}

/** Записать черновик; если текст вернули к исходному — убрать. */
export function writeDraft<T extends Record<string, unknown>>(
  store: Store,
  key: string,
  draft: Draft<T>,
): void {
  try {
    if (same(draft.value, draft.base)) store.removeItem(PREFIX + key);
    else store.setItem(PREFIX + key, JSON.stringify(draft));
  } catch {
    // хранилище закрыто или переполнено: форма работает и без черновика
  }
}

export function dropDraft(store: Store, key: string): void {
  try {
    store.removeItem(PREFIX + key);
  } catch {
    // нечего убирать
  }
}
