'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

/**
 * Шапка пошагового мастера: полоса, «Шаг 2 из 3» и заголовок — что сделать
 * сейчас. Одна на все мастера кабинета (видео, аудио, опрос, тест). Держите её
 * на одном месте между шагами: при смене шага фокус переходит на заголовок,
 * и экранный диктор говорит, что делать дальше.
 */
export function Steps({
  current,
  titles,
  hint,
}: {
  /** Номер шага, с 1. */
  current: number;
  /** Заголовок каждого шага; их число — число шагов. */
  titles: readonly string[];
  hint?: string | undefined;
}) {
  const t = useTranslations('cabinet.steps');
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(current);
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    heading.current?.focus();
  }, [current]);
  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden="true" className="flex gap-1.5">
        {titles.map((title, i) => (
          <span
            key={title}
            className={`h-1.5 flex-1 rounded-full ${i < current ? 'bg-accent' : 'bg-line'}`}
          />
        ))}
      </div>
      <p className="text-sm text-ink-2">{t('stepOf', { step: current, total: titles.length })}</p>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-xl font-bold outline-none">
        {titles[current - 1]}
      </h2>
      {hint ? <p className="text-ink-2">{hint}</p> : null}
    </div>
  );
}
