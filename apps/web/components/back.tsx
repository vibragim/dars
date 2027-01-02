'use client';

import type { MouseEvent, ReactNode } from 'react';
import { cameFrom } from '@/lib/came-from';
import { Icon } from './icons';
import Link from './link';

/**
 * Ссылка «назад» — одинаковая на всём сайте. Ведёт на страницу выше; если
 * человек пришёл прямо с неё, возвращает на то же место списка, а не в начало.
 */
export function Back({ href, children }: { href: string; children: ReactNode }) {
  function onClick(event: MouseEvent) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!cameFrom(href)) return;
    event.preventDefault();
    window.history.back();
  }
  return (
    <Link
      href={href}
      onClick={onClick}
      className="flex min-h-11 items-center gap-1 self-start text-accent underline-offset-4 hover:underline"
    >
      <Icon name="chevronStart" className="shrink-0 rtl:-scale-x-100" />
      <span className="line-clamp-2">{children}</span>
    </Link>
  );
}
