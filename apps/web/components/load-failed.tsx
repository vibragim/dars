'use client';

import { useTranslations } from 'next-intl';
import { RetryButton } from './retry-button';

/** «Не загрузилось»: отличается от «пусто», и есть что нажать. */
export function LoadFailed() {
  const t = useTranslations('app');
  return (
    <section
      role="alert"
      className="flex flex-col items-start gap-4 rounded-3xl border border-line bg-surface p-6"
    >
      <h2 className="font-serif text-2xl font-bold">{t('errorTitle')}</h2>
      <p className="text-ink-2">{t('errorText')}</p>
      <RetryButton />
    </section>
  );
}
