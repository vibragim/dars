'use client';

import { useTranslations } from 'next-intl';
import { PRIMARY } from './cabinet/styles';

export function RetryButton() {
  const t = useTranslations('app');
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className={`${PRIMARY} self-start`}
    >
      {t('retry')}
    </button>
  );
}
