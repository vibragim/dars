'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { forgotHref, loginHref } from '@/lib/return-to';
import { postJson } from './api';
import { AuthCard, Field, Notice, PasswordField, SubmitButton, useErrorText } from './ui';

const linkClass =
  'inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4';

/**
 * Токен из письма приходит во фрагменте (#…): он не попадает в журналы сервера
 * и в Referer. Сразу убираем его из адресной строки.
 */
function useFragmentToken(): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  // Ref переживает двойной запуск эффекта в StrictMode: фрагмент читаем ровно один раз.
  const captured = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (captured.current === undefined) {
      const value = window.location.hash.slice(1);
      captured.current = /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
      history.replaceState(history.state, '', window.location.pathname);
    }

    setToken(captured.current);
  }, []);
  return token;
}

/**
 * Подтвердить почту: ссылка из письма и пароль, который человек задал при
 * регистрации. После этого вход выполнен, и он возвращается туда, откуда пришёл.
 */
export function VerifyEmail({ next }: { next: string | null }) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const router = useRouter();
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = token === null ? 'invalid_token' : error;
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || busy) return;
    const password = new FormData(event.currentTarget).get('password');
    setBusy(true);
    setError(null);
    const result = await postJson('/api/auth/verify-email', { token, password });
    if (result.ok) {
      router.replace(next ?? '/');
      router.refresh();
      return;
    }
    setBusy(false);
    setError(result.error);
  }
  return (
    <AuthCard title={t('verifyTitle')}>
      {code ? <Notice kind="error">{errorText(code)}</Notice> : null}
      {code === 'invalid_token' ? (
        <Link href={loginHref(next)} className={linkClass}>
          {t('loginTitle')}
        </Link>
      ) : (
        <>
          <p>{t('verifyHint')}</p>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <PasswordField label={t('password')} autoComplete="current-password" />
            <SubmitButton busy={busy || token === undefined}>{t('verifyButton')}</SubmitButton>
          </form>
          <Link href={forgotHref(next)} className={linkClass}>
            {t('forgot')}
          </Link>
        </>
      )}
    </AuthCard>
  );
}

/** Ссылка «снять паузу входа» срабатывает сама. */
export function UnlockLogin() {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const token = useFragmentToken();
  const [state, setState] = useState<'pending' | 'ok' | 'error'>('pending');
  const sent = useRef(false);
  useEffect(() => {
    if (token === undefined || sent.current) return;
    sent.current = true;
    if (token === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- результат проверки ссылки
      setState('error');
      return;
    }
    void postJson('/api/auth/unlock', { token }).then((r) => setState(r.ok ? 'ok' : 'error'));
  }, [token]);
  return (
    <AuthCard title={t('unlockTitle')}>
      {state === 'pending' ? <p role="status">{t('verifying')}</p> : null}
      {state === 'ok' ? <Notice kind="success">{t('unlocked')}</Notice> : null}
      {state === 'error' ? <Notice kind="error">{errorText('invalid_token')}</Notice> : null}
      {state !== 'pending' ? (
        <Link href="/auth/login" className={linkClass}>
          {t('loginTitle')}
        </Link>
      ) : null}
    </AuthCard>
  );
}

export function ForgotForm({ next }: { next: string | null }) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '');
    setBusy(true);
    setError(null);
    const result = await postJson('/api/auth/password/forgot', { email, next });
    setBusy(false);
    if (result.ok) setSentTo(email);
    else setError(errorText(result.error));
  }
  return (
    <AuthCard title={t('forgotTitle')}>
      {sentTo ? (
        <Notice kind="success">{t('checkEmail', { email: sentTo })}</Notice>
      ) : (
        <>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Field
              label={t('email')}
              name="email"
              type="email"
              required
              autoComplete="email"
              inputMode="email"
              maxLength={254}
            />
            <SubmitButton busy={busy}>{t('forgotButton')}</SubmitButton>
          </form>
        </>
      )}
    </AuthCard>
  );
}

export function ResetForm({ next }: { next: string | null }) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const token = useFragmentToken();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const password = new FormData(event.currentTarget).get('password');
    setBusy(true);
    setError(null);
    const result = await postJson('/api/auth/password/reset', { token, password });
    setBusy(false);
    if (result.ok) setDone(true);
    else setError(errorText(result.error));
  }
  if (token === null) {
    return (
      <AuthCard title={t('resetTitle')}>
        <Notice kind="error">{errorText('invalid_token')}</Notice>
        <Link href={forgotHref(next)} className={linkClass}>
          {t('forgotTitle')}
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={t('resetTitle')}>
      {done ? (
        <>
          <Notice kind="success">{t('resetDone')}</Notice>
          <Link href={loginHref(next)} className={linkClass}>
            {t('loginTitle')}
          </Link>
        </>
      ) : (
        <>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <PasswordField
              label={t('newPassword')}
              hint={t('passwordHint')}
              autoComplete="new-password"
            />
            <SubmitButton busy={busy || token === undefined}>{t('resetButton')}</SubmitButton>
          </form>
        </>
      )}
    </AuthCard>
  );
}
