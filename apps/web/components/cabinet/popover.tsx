'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Строка выпадающего списка. */
export const POPOVER_ITEM =
  'flex min-h-11 w-full flex-col justify-center rounded-xl px-3 py-2 [text-align:inherit] hover:bg-surface-2';

/**
 * Кнопка и список действий под ней. Закрывается клавишей Esc, нажатием мимо и
 * когда фокус ушёл; после Esc и выбора фокус возвращается на кнопку.
 */
export function Popover({
  label,
  trigger,
  className,
  children,
}: {
  /** Имя кнопки для диктора. */
  label: string;
  trigger: ReactNode;
  className: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  /** Сколько раз закрыли клавишей или выбором: тогда фокус — на кнопку. */
  const [closed, setClosed] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // нижняя строка списка: меню видно целиком, а не под вкладками
    list.current?.scrollIntoView({ block: 'nearest' });
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    setClosed((n) => n + 1);
  };
  useEffect(() => {
    if (closed > 0) button.current?.focus();
  }, [closed]);
  return (
    <div
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation();
        close();
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={className}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={list}
          className="absolute end-0 top-full z-20 mt-1 w-64 max-w-[calc(100vw-3rem)] scroll-mb-24 rounded-2xl border border-line bg-surface p-1.5 shadow-lg"
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
