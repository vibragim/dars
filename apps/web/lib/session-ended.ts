/**
 * Сеанс кончился, пока страница кабинета открыта. Отказ «войдите снова» приходит
 * в любую из двух десятков форм, поэтому ссылку на вход показывает одно место —
 * SessionEnded в макете кабинета, а запросы только сообщают сюда.
 */
const EVENT = 'it:studio-session';

/** Ответ кабинета получен: 401 — сеанса нет, удача — снова есть (вошли в другой вкладке). */
export function noteStudioResponse(url: string, status: number): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (!url.startsWith('/api/studio')) return;
  if (status !== 401 && status >= 300) return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: status === 401 }));
}

export function onStudioSession(listener: (ended: boolean) => void): () => void {
  const handle = (e: Event) => listener((e as CustomEvent<boolean>).detail);
  window.addEventListener(EVENT, handle);
  return () => window.removeEventListener(EVENT, handle);
}
