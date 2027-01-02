'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { loginHref } from '@/lib/return-to';
import type { FormCaptcha } from '@/server/auth/captcha';
import { postJson } from './api';
import { BuiltinCaptcha } from './builtin-captcha';
import { Captcha } from './captcha';
import { CodeStep } from './code-step';
import { ConsentField } from './consent';
import { OAuthButtons, type OAuthProviderKey } from './login-form';
import { AuthCard, Field, Notice, PasswordField, SubmitButton, useErrorText } from './ui';

type Entry = { email: string; password: string; consent: boolean };

export function RegisterForm({
  providers,
  captcha,
  started,
  next,
  why,
  initialError,
}: {
  providers: readonly OAuthProviderKey[];
  captcha: FormCaptcha | null;
  /** Регистрация уже начата в этом браузере: сразу поле для кода. */
  started: { email: string; next: string | null } | null;
  next: string | null;
  /** Зачем входить: только про разделы, включённые на сайте. */
  why: string;
  initialError: string | null;
}) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ? errorText(initialError) : null);
  const [consent, setConsent] = useState(false);
  const [codeFor, setCodeFor] = useState(started);
  const [attempt, setAttempt] = useState(0);
  /** Проверка «не робот» начинается, когда человек взялся за форму, и идёт, пока он её заполняет. */
  const [touched, setTouched] = useState(false);
  const token = useRef<string | null>(null);
  /** Форму отправили раньше, чем закончилась проверка: уйдёт сама, как только она пройдёт. */
  const queued = useRef<Entry | null>(null);

  async function send(entry: Entry, retry: boolean) {
    setBusy(true);
    setError(null);
    const captchaToken = token.current;
    token.current = null;
    const result = await postJson('/api/auth/register', {
      ...entry,
      next,
      ...(captchaToken ? { captchaToken } : {}),
    });
    // Ответ одинаковый для новой и уже занятой почты — не раскрываем, кто зарегистрирован.
    if (result.ok) {
      setBusy(false);
      setCodeFor({ email: entry.email, next });
      return;
    }
    setAttempt((n) => n + 1);
    // ответ проверки устарел, пока форма была открыта: новый решится сам
    if (result.error === 'captcha_required' && captcha?.kind === 'builtin' && retry) {
      queued.current = entry;
      return;
    }
    setBusy(false);
    setError(errorText(result.error, result.retryAfterSec));
  }

  function onToken(value: string) {
    token.current = value;
    const entry = queued.current;
    queued.current = null;
    if (entry) void send(entry, false);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const entry = {
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
      consent,
    };
    if (captcha && !token.current) {
      if (captcha.kind === 'yandex') return setError(errorText('captcha_required'));
      setTouched(true);
      setBusy(true);
      queued.current = entry;
      return;
    }
    void send(entry, true);
  }

  if (codeFor) {
    return (
      <CodeStep
        email={codeFor.email}
        next={codeFor.next}
        onChangeEmail={() => {
          setCodeFor(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  return (
    <AuthCard title={t('registerTitle')}>
      <p className="text-ink-2">{why}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <form onSubmit={onSubmit} onFocus={() => setTouched(true)} className="flex flex-col gap-4">
        <Field
          label={t('email')}
          name="email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          maxLength={254}
        />
        <PasswordField label={t('password')} hint={t('passwordHint')} autoComplete="new-password" />
        <ConsentField checked={consent} onChange={setConsent} />
        {captcha?.kind === 'builtin' && touched ? (
          <BuiltinCaptcha key={attempt} onToken={onToken} passed="passed" />
        ) : null}
        {captcha?.kind === 'yandex' ? (
          <Captcha siteKey={captcha.siteKey} locale={locale} onToken={onToken} resetKey={attempt} />
        ) : null}
        <SubmitButton busy={busy}>{t('registerButton')}</SubmitButton>
      </form>
      <OAuthButtons providers={providers} next={next} consent={consent} />
      <p>
        {t('haveAccount')}{' '}
        <Link
          href={loginHref(next)}
          className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
        >
          {t('loginTitle')}
        </Link>
      </p>
    </AuthCard>
  );
}
