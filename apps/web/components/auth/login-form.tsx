'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { homeAfterLogin } from '@/lib/after-login';
import { loginEmail } from '@/lib/login-name';
import { forgotHref, registerHref, safeReturn } from '@/lib/return-to';
import type { FormCaptcha } from '@/server/auth/captcha';
import { postJson } from './api';
import { BuiltinCaptcha } from './builtin-captcha';
import { Captcha } from './captcha';
import { CodeStep } from './code-step';
import { AuthCard, Field, Notice, PasswordField, SubmitButton, useErrorText } from './ui';

export type OAuthProviderKey = 'vk' | 'yandex';

export function LoginForm({
  initialError,
  captcha,
  providers,
  demoDomain,
  next,
  why,
}: {
  initialError: string | null;
  captcha: FormCaptcha | null;
  providers: readonly OAuthProviderKey[];
  /** Только сайт показа: вход по короткому логину. */
  demoDomain: string | null;
  /** Куда вернуть после входа: уже проверенный адрес своего сайта. */
  next: string | null;
  /** Зачем входить: только про разделы, включённые на сайте. */
  why: string;
}) {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(initialError ? errorText(initialError) : null);
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Пароль верный, а почта не подтверждена: сервер уже выслал новый код. */
  const [codeFor, setCodeFor] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage(null);
    const result = await postJson('/api/auth/login', {
      email: loginEmail(String(form.get('email') ?? ''), demoDomain),
      password: form.get('password'),
      next,
      ...(captchaToken ? { captchaToken } : {}),
    });
    if (result.ok) {
      // Команде после пароля нужен код TOTP — это шаг на странице профиля.
      const me = await fetch('/api/auth/me', { credentials: 'same-origin' })
        .then((r) => r.json())
        .catch(() => ({}));
      const back = safeReturn(next);
      router.replace(
        me?.mfaSatisfied === false
          ? `/me${back ? `?next=${encodeURIComponent(back)}` : ''}`
          : (back ?? homeAfterLogin(me?.role)),
      );
      router.refresh();
      return;
    }
    setBusy(false);
    setCaptchaToken(null);
    setAttempt((n) => n + 1);
    if (result.error === 'captcha_required') setNeedCaptcha(true);
    if (result.error === 'email_not_verified' && result.data?.codeSent === true) {
      setMessage(null);
      setCodeFor(String(form.get('email') ?? ''));
      return;
    }
    setMessage(errorText(result.error, result.retryAfterSec));
  }

  if (codeFor) {
    return <CodeStep email={codeFor} next={next} onChangeEmail={() => setCodeFor(null)} />;
  }
  return (
    <AuthCard title={t('loginTitle')}>
      <p className="text-ink-2">{why}</p>
      {message ? <Notice kind="error">{message}</Notice> : null}
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate={false}>
        <Field
          label={t(demoDomain ? 'login' : 'email')}
          name="email"
          type={demoDomain ? 'text' : 'email'}
          required
          autoComplete={demoDomain ? 'username' : 'email'}
          inputMode={demoDomain ? 'text' : 'email'}
          autoCapitalize="none"
          maxLength={254}
        />
        <PasswordField
          label={t('password')}
          autoComplete="current-password"
          {...(demoDomain ? { minLength: 1 } : {})}
        />
        {needCaptcha && !captcha ? <Notice kind="error">{t('captchaUnavailable')}</Notice> : null}
        {needCaptcha && captcha?.kind === 'yandex' ? (
          <Captcha
            siteKey={captcha.siteKey}
            locale={locale}
            onToken={setCaptchaToken}
            resetKey={attempt}
          />
        ) : null}
        {needCaptcha && captcha?.kind === 'builtin' ? (
          // каждая попытка тратит ответ: новая попытка — новое задание
          <BuiltinCaptcha key={attempt} onToken={setCaptchaToken} />
        ) : null}
        <SubmitButton busy={busy}>{t('loginButton')}</SubmitButton>
      </form>
      <Link
        href={forgotHref(next)}
        className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
      >
        {t('forgot')}
      </Link>
      <OAuthButtons providers={providers} next={next} />
      <p>
        {t('noAccount')}{' '}
        <Link
          href={registerHref(next)}
          className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
        >
          {t('registerTitle')}
        </Link>
      </p>
    </AuthCard>
  );
}

/** Только подключённые способы: кнопка, которая ведёт к ошибке, хуже её отсутствия. */
export function OAuthButtons({
  providers,
  next,
  consent,
}: {
  providers: readonly OAuthProviderKey[];
  next: string | null;
  /** Только на странице регистрации: отмечено ли согласие на обработку данных. */
  consent?: boolean;
}) {
  const t = useTranslations('auth');
  if (providers.length === 0) return null;
  // Обычные ссылки: переход на сайт провайдера — полная навигация, не fetch.
  const cls =
    'flex min-h-12 items-center justify-center rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold';
  return (
    <div className="flex flex-col gap-3">
      <p className="text-center text-ink-2">{t('or')}</p>
      {consent === false ? (
        <p className="text-center text-sm text-ink-2">{t('consent.first')}</p>
      ) : (
        providers.map((provider) => (
          <a key={provider} href={oauthHref(provider, next, consent)} className={cls}>
            {t(provider === 'vk' ? 'withVk' : 'withYandex')}
          </a>
        ))
      )}
    </div>
  );
}

function oauthHref(provider: OAuthProviderKey, next: string | null, consent?: boolean): string {
  const query = new URLSearchParams({
    ...(next ? { next } : {}),
    ...(consent ? { consent: '1' } : {}),
  });
  return `/api/auth/oauth/${provider}/start${query.size > 0 ? `?${query}` : ''}`;
}
