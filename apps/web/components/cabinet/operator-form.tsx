'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';
import type { PrivacyOperator } from '@/lib/privacy';
import { PRIMARY } from './parts';
import { useSave } from './use-save';

/** Кто отвечает за персональные данные: без этого регистрация закрыта. */
export function OperatorForm({ initial }: { initial: PrivacyOperator | null }) {
  const t = useTranslations('cabinet.operator');
  const tc = useTranslations('cabinet');
  const [value, setValue] = useState({
    name: initial?.name ?? '',
    address: initial?.address ?? '',
    email: initial?.email ?? '',
    registry: initial?.registry ?? '',
  });
  const { busy, result, run, reset } = useSave();
  const field = (key: keyof typeof value) => ({
    name: key,
    value: value[key],
    label: t(key),
    hint: t(`${key}Hint`),
    onChange: (e: { target: { value: string } }) => {
      const text = e.target.value;
      reset();
      setValue((prev) => ({ ...prev, [key]: text }));
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void run(() => postJson('/api/studio/operator', value));
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <Field {...field('name')} required minLength={3} maxLength={200} />
      <Field {...field('address')} required minLength={5} maxLength={300} />
      <Field {...field('email')} type="email" required maxLength={254} dir="ltr" />
      <Field {...field('registry')} maxLength={50} />
      <p className="text-ink-2">{t('duty')}</p>
      <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
        {busy ? tc('saving') : tc('save')}
      </button>
      {result && 'error' in result ? (
        <Notice kind="error">
          {tc(result.error === 'invalid' ? 'operator.bad' : 'errors.generic')}
        </Notice>
      ) : null}
      {result && 'changed' in result ? <Notice kind="success">{t('saved')}</Notice> : null}
      {initial ? (
        <Link
          href="/privacy"
          target="_blank"
          className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('see')}
        </Link>
      ) : null}
    </form>
  );
}
