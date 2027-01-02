'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { LoadFailed } from '@/components/load-failed';

/** Страница не собралась (например, недоступна база): шапка и вкладки остаются. */
export default function ErrorPage() {
  const t = useTranslations('app');
  return (
    <div className="flex flex-col items-start gap-5">
      {/* повтор — полной загрузкой: сервер собирает страницу заново */}
      <LoadFailed />
      <Link
        href="/"
        className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
      >
        {t('toHome')}
      </Link>
    </div>
  );
}
