'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** После действия ждём новое состояние вопроса, чтобы перевести на него фокус. */
let waiting = false;

/**
 * Вызвать перед router.refresh() после действия с вопросом. Кнопки действия
 * после обновления может уже не быть (вопрос отклонён, форма ответа сменилась),
 * поэтому фокус переходит на строку о том, что стало с вопросом.
 */
export function focusStateAfterRefresh(): void {
  waiting = true;
}

/**
 * Строка состояния вопроса в кабинете. signature меняется вместе с
 * состоянием; когда оно сменилось после действия, строка берёт фокус, и
 * диктор читает новое состояние.
 */
export function StateLine({ signature, children }: { signature: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!waiting) return;
    waiting = false;
    box.current?.focus();
  }, [signature]);
  // ушли на другую страницу, не дождавшись обновления: чужой строке фокус не нужен
  useEffect(
    () => () => {
      waiting = false;
    },
    [],
  );
  return (
    <div ref={box} tabIndex={-1} role="status" className="flex flex-col gap-2 outline-none">
      {children}
    </div>
  );
}
