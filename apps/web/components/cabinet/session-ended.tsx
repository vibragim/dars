'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import Link from '@/components/link';
import { loginHref } from '@/lib/return-to';
import { onStudioSession } from '@/lib/session-ended';

/** Сеанс кончился: вход с возвратом на эту же страницу. Одно место на весь кабинет. */
export function SessionEnded() {
  const t = useTranslations('cabinet.session');
  const path = usePathname();
  const [from, setFrom] = useState<string | null>(null);
  useEffect(
    () =>
      onStudioSession((ended) =>
        setFrom(ended ? window.location.pathname + window.location.search : null),
      ),
    [],
  );
  if (from === null || !from.startsWith(path)) return null;
  return (
    <div
      role="alert"
      className="sticky top-20 z-20 mb-5 flex flex-wrap items-center gap-x-4 rounded-2xl border border-danger bg-surface px-4 py-2"
    >
      <p className="py-1">{t('ended')}</p>
      <Link
        href={loginHref(from)}
        className="flex min-h-11 items-center font-semibold text-accent underline underline-offset-4"
      >
        {t('login')}
      </Link>
    </div>
  );
}
