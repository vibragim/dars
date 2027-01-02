'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

type Note = { text: string; seq: number };

/**
 * Итог действия на странице кабинета («Опубликован», «Срок сохранён»). Кнопка,
 * на которой был фокус, после действия обычно исчезает вместе с прежним видом
 * страницы, поэтому фокус переходит на итог: с клавиатуры и с экранным диктором
 * понятно, что всё прошло. Данные страницы обновляются; заметка мастера
 * («?saved=…») к этому времени устарела — адрес без неё.
 */
export function useActionNote() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [note, setNote] = useState<Note | null>(null);
  const done = (text: string) => {
    setNote((n) => ({ text, seq: (n?.seq ?? 0) + 1 }));
    if (params.has('saved')) router.replace(pathname, { scroll: false });
    else router.refresh();
  };
  return { note, done };
}

/** Стоит в постоянном месте страницы: при обновлении данных не пересоздаётся и фокус не теряет. */
export function ActionNote({ note }: { note: Note | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!note) return;
    // после того, как свои эффекты отработают все кнопки (ConfirmButton возвращает фокус себе)
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [note]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className="rounded-xl border border-success p-4 text-success outline-none empty:hidden"
    >
      {note?.text ?? ''}
    </p>
  );
}

/**
 * Заметка мастера после сохранения («?saved=…»): страница открылась — фокус на
 * ней. problem — сделано не всё (например, запись опубликована, а сообщить не вышло).
 */
export function SavedNote({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => ref.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [text]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className="rounded-xl border border-success p-4 text-success outline-none"
    >
      {text}
    </p>
  );
}
