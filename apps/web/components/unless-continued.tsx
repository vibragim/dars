'use client';

import type { ReactNode } from 'react';
import { useContinued } from '@/lib/continued';

/** Прячет карточку или весь ряд, если эти уроки уже показаны в «Продолжить». */
export function UnlessContinued({ slugs, children }: { slugs: string[]; children: ReactNode }) {
  const continued = useContinued();
  return slugs.every((s) => continued.has(s)) ? null : children;
}
