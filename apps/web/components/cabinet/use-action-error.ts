'use client';

import { useTranslations } from 'next-intl';

/** Текст ошибки действия в кабинете по коду ответа; незнакомый код — other или общий текст. */
export function useActionError() {
  const t = useTranslations('cabinet.actionErrors');
  return (code: string, other?: string) => (t.has(code) ? t(code) : (other ?? t('generic')));
}
