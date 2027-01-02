'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Пока файл обрабатывается, обновлять страницу раз в 5 с. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(() => router.refresh(), 5000);
    return () => window.clearInterval(id);
  }, [router]);
  return null;
}

/**
 * Кнопка сейчас пропадёт (на её месте будет другая): фокус — на строку состояния
 * урока под заголовком. Экран при этом не прокручивается.
 */
export const focusLessonState = () =>
  document.getElementById('lesson-state')?.focus({ preventScroll: true });
