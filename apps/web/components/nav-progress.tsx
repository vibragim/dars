'use client';

import { usePendingHref } from '@/lib/nav-pending';

/** Полоса вверху экрана: нажатие принято, страница открывается. */
export function NavProgress() {
  return usePendingHref() === null ? null : <div aria-hidden="true" className="nav-progress" />;
}
