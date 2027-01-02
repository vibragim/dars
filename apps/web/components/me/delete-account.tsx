'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { postJson } from '../auth/api';
import { forgetHere, forgetPushHere } from '../auth/logout';
import { Notice, PasswordField, SubmitButton, useErrorText } from '../auth/ui';

/** Удаление аккаунта: пароль (если он есть) и отметка, что это насовсем. */
export function DeleteAccountForm({ withPassword }: { withPassword: boolean }) {
  const t = useTranslations('me');
  const ta = useTranslations('auth');
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    setBusy(true);
    setError(null);
    const r = await postJson('/api/me/delete', {
      confirm: true,
      ...(typeof password === 'string' ? { password } : {}),
    });
    if (!r.ok) {
      setBusy(false);
      setError(errorText(r.error, r.retryAfterSec));
      return;
    }
    await forgetPushHere();
    forgetHere();
    // полная загрузка: в памяти страницы не должно остаться данных аккаунта
    window.location.replace('/');
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {error ? <Notice kind="error">{error}</Notice> : null}
      {withPassword ? (
        <PasswordField label={ta('password')} autoComplete="current-password" minLength={1} />
      ) : null}
      <label className="flex min-h-12 items-start gap-3">
        <input type="checkbox" required className="mt-0.5 size-6 shrink-0 accent-(--accent)" />
        <span>{t('delete.confirm')}</span>
      </label>
      <SubmitButton busy={busy}>{t('delete.button')}</SubmitButton>
      <Link
        href="/me"
        className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
      >
        {t('delete.keep')}
      </Link>
    </form>
  );
}
