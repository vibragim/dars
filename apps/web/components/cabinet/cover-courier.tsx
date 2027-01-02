'use client';

import { useEffect } from 'react';

const KEY = 'covers:checked';
const EVERY_MS = 10 * 60_000;

/**
 * Обложки новых роликов YouTube: сервер в России их часто не получает, а браузер
 * преподавателя — да. Пока открыт кабинет, он тихо скачивает недостающие и отдаёт
 * сайту (ADR 0031). Не вышло — ничего не показываем, попробуем в другой раз.
 */
async function carry(signal: AbortSignal): Promise<void> {
  const r = await fetch('/api/studio/covers', { signal });
  if (!r.ok) return;
  const { covers } = (await r.json()) as { covers: Array<{ id: string; url: string }> };
  let failed = 0;
  for (const { id, url } of covers) {
    if (failed >= 3) return; // YouTube не открывается и здесь
    try {
      const image = await fetch(url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      if (!image.ok) continue; // у ролика нет картинки
      await fetch(`/api/studio/covers/${id}`, {
        method: 'PUT',
        body: await image.blob(),
        signal,
      });
      failed = 0;
    } catch {
      if (signal.aborted) return;
      failed += 1;
    }
  }
}

export function CoverCourier() {
  useEffect(() => {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < EVERY_MS) return;
    const stop = new AbortController();
    // сначала страница, потом картинки
    const timer = setTimeout(() => {
      sessionStorage.setItem(KEY, String(Date.now()));
      void carry(stop.signal).catch(() => undefined);
    }, 2000);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, []);
  return null;
}
