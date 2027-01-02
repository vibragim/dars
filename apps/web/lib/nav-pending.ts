import { useSyncExternalStore } from 'react';

/**
 * Куда человек сейчас переходит: ссылка нажата, а новая страница ещё в пути.
 * По этому сайт отвечает на нажатие сразу — полосой вверху и подсветкой вкладки.
 */
let pending: { href: string } | null = null;
const listeners = new Set<() => void>();

function set(next: typeof pending) {
  pending = next;
  for (const listener of listeners) listener();
}

/** Переход начался; вернуть функцию «закончился». Более поздний переход чужим концом не гасим. */
export function beginNavigation(href: string): () => void {
  const mine = { href };
  set(mine);
  return () => {
    if (pending === mine) set(null);
  };
}

export const pendingHref = (): string | null => pending?.href ?? null;

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Адрес, на который идёт переход, или null. */
export const usePendingHref = () => useSyncExternalStore(subscribe, pendingHref, () => null);

/** Только путь, без параметров и якоря: по нему выбирается вкладка. */
export const pathOf = (href: string): string => href.split(/[?#]/, 1)[0] || '/';
