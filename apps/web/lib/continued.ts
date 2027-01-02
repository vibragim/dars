import { useSyncExternalStore } from 'react';

/**
 * Уроки, которые гость видит в «Продолжить». Их знает только его устройство,
 * поэтому сервер не может убрать их из «Что нового» — это делает страница.
 */
let slugs: ReadonlySet<string> = new Set();
const NONE: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function setContinued(next: string[]): void {
  slugs = new Set(next);
  for (const l of listeners) l();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useContinued = (): ReadonlySet<string> =>
  useSyncExternalStore(
    subscribe,
    () => slugs,
    () => NONE,
  );
