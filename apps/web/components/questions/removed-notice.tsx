'use client';

import { useEffect, useRef } from 'react';
import { editLessonUrl } from '@/lib/lesson-tab';

/**
 * «Вопрос удалён»: появляется после удаления и сразу берёт фокус, диктор её
 * читает. ?removed= тут же убирается из адреса (без перезагрузки и через
 * history роутера), чтобы после обновления страницы строки уже не было.
 */
export function RemovedNotice({ text }: { text: string }) {
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    box.current?.focus();
    editLessonUrl((params) => params.delete('removed'));
  }, []);
  return (
    <p
      ref={box}
      tabIndex={-1}
      role="status"
      className="rounded-xl border border-success p-4 text-success outline-none"
    >
      {text}
    </p>
  );
}
