'use client';

import { useEffect, useRef } from 'react';
import { focusLost } from '@/lib/focus';

/**
 * Кнопка исчезла вместе со своим действием: фокус — на сообщение о том, что вышло
 * (ему нужен tabIndex={-1}), а не в начало страницы. Если человек уже перешёл к
 * другому элементу, фокус не трогаем.
 */
export function useFocusAfter<T extends HTMLElement>(done: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (done && focusLost()) ref.current?.focus({ preventScroll: true });
  }, [done]);
  return ref;
}
