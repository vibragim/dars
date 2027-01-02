'use client';

import { useTranslations } from 'next-intl';
import { useId, useState, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { Icon } from '../icons';

const KNOWN_ERRORS = new Set([
  'invalid_credentials',
  'locked',
  'captcha_required',
  'rate_limited',
  'too_short',
  'too_long',
  'common',
  'contains_email',
  'invalid_token',
  'invalid_code',
  'invalid_input',
  'provider_not_configured',
  'access_denied',
  'oauth_failed',
  'invalid_state',
  'not_started',
  'already_enabled',
  'email_not_verified',
  'wrong_password',
  'wrong_current_password',
  'consent_required',
  'registration_closed',
  'code_rejected',
  'signup_expired',
  'no_password',
]);

/** Текст ошибки по коду API; неизвестные коды — общий текст (без технических подробностей). */
export function useErrorText() {
  const t = useTranslations('auth.errors');
  return (code: string, retryAfterSec?: number) => {
    if (code === 'locked')
      return t('locked', { minutes: Math.max(1, Math.ceil((retryAfterSec ?? 900) / 60)) });
    return KNOWN_ERRORS.has(code) ? t(code as 'generic') : t('generic');
  };
}

/** Поле ввода с подписью; подсказка и ошибка связаны с полем для экранного диктора. */
export function Field({
  label,
  hint,
  error,
  ref,
  ...input
}: {
  label: string;
  hint?: string;
  error?: string | null;
  /** Чтобы перевести фокус на поле с ошибкой. */
  ref?: Ref<HTMLInputElement>;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        aria-describedby={describedBy || undefined}
        aria-invalid={error ? true : undefined}
        className="min-h-12 rounded-xl border border-field bg-surface px-4 text-ink placeholder:text-ink-2"
        {...input}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-2">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function PasswordField({
  label,
  hint,
  autoComplete,
  name = 'password',
  minLength = 10,
}: {
  label: string;
  hint?: string;
  /** new-password — новый пароль: под полем видно, хватает ли длины. */
  autoComplete: 'new-password' | 'current-password';
  name?: string;
  minLength?: number;
}) {
  const t = useTranslations('auth');
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [length, setLength] = useState(0);
  const missing = minLength - length;
  const showLength = autoComplete === 'new-password' && length > 0;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <div className="flex items-stretch gap-2">
        <input
          id={id}
          name={name}
          onChange={(e) => setLength([...e.target.value].length)}
          type={visible ? 'text' : 'password'}
          required
          minLength={minLength}
          maxLength={256}
          autoComplete={autoComplete}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4 text-ink"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-label={visible ? t('hidePassword') : t('showPassword')}
          className="grid size-12 shrink-0 place-items-center rounded-xl border border-line bg-surface text-ink"
        >
          <Icon name={visible ? 'eyeOff' : 'eye'} />
        </button>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-2">
          {hint}
        </p>
      ) : null}
      {showLength ? (
        <p className={`text-sm ${missing > 0 ? 'text-ink-2' : 'text-success'}`}>
          {missing > 0 ? t('passwordMore', { count: missing }) : t('passwordLongEnough')}
        </p>
      ) : null}
    </div>
  );
}

export function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  const t = useTranslations('auth');
  return (
    <button
      type="submit"
      disabled={busy}
      aria-busy={busy}
      className="min-h-12 rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent disabled:opacity-70"
    >
      {busy ? t('submitting') : children}
    </button>
  );
}

/** Сообщение об ошибке или успехе; озвучивается экранным диктором. */
export function Notice({ kind, children }: { kind: 'error' | 'success'; children: ReactNode }) {
  return (
    <p
      role={kind === 'error' ? 'alert' : 'status'}
      className={`rounded-xl border p-4 ${
        kind === 'error' ? 'border-danger text-danger' : 'border-success text-success'
      }`}
    >
      {children}
    </p>
  );
}

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-5">
      <h1 className="font-serif text-3xl font-bold">{title}</h1>
      {children}
    </section>
  );
}
