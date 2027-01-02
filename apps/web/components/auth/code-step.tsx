'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { postJson } from './api';
import { AuthCard, Field, Notice, SubmitButton, useErrorText } from './ui';

/** Письму нужно время: сразу просить второе незачем. */
const RESEND_AFTER_SEC = 60;

/** Второй шаг регистрации: 6 цифр из письма на том же экране. */
export function CodeStep({
  email,
  next,
  onChangeEmail,
}: {
  email: string;
  next: string | null;
  onChangeEmail: () => void;
}) {
  const t = useTranslations('auth');
  const errorText = useErrorText();
  const router = useRouter();
  const field = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [wait, setWait] = useState(RESEND_AFTER_SEC);

  useEffect(() => {
    // форма была длиннее: без этого заголовок нового шага остался бы за верхним краем
    window.scrollTo(0, 0);
    field.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function verify(value: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResent(false);
    const result = await postJson('/api/auth/verify-code', { code: value });
    if (result.ok) {
      router.replace(next ?? '/');
      router.refresh();
      return;
    }
    setBusy(false);
    setError(errorText(result.error));
    // связь пропала: цифры верные, набирать их снова незачем
    if (result.error === 'code_rejected') setCode('');
    field.current?.focus();
  }

  async function resend() {
    if (busy || wait > 0) return;
    setBusy(true);
    setError(null);
    setResent(false);
    const result = await postJson('/api/auth/verify-code/resend', {});
    setBusy(false);
    if (!result.ok) return setError(errorText(result.error));
    setCode('');
    setResent(true);
    setWait(RESEND_AFTER_SEC);
    field.current?.focus();
  }

  return (
    <AuthCard title={t('codeTitle')}>
      <p>
        {t.rich('codeSent', {
          email: () => (
            <bdi dir="ltr" className="font-semibold wrap-anywhere">
              {email}
            </bdi>
          ),
        })}
      </p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {resent ? <Notice kind="success">{t('codeResent')}</Notice> : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void verify(code);
        }}
        className="flex flex-col gap-4"
      >
        <Field
          ref={field}
          label={t('codeLabel')}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          required
          dir="ltr"
          value={code}
          className="min-h-14 rounded-xl border border-field bg-surface px-4 text-center font-mono text-2xl tracking-[0.4em] text-ink"
          onChange={(event) => {
            const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(digits);
            // последняя цифра или вставка кода: кнопку нажимать не нужно
            if (digits.length === 6 && digits !== code) void verify(digits);
          }}
        />
        <SubmitButton busy={busy}>{t('codeButton')}</SubmitButton>
      </form>
      <div className="flex flex-col items-start">
        {wait > 0 ? (
          <p className="inline-flex min-h-11 items-center text-ink-2">
            {t('codeResendIn', { seconds: wait })}
          </p>
        ) : (
          <button
            type="button"
            onClick={() => void resend()}
            aria-disabled={busy || undefined}
            className="min-h-11 text-start text-accent underline underline-offset-4"
          >
            {t('codeResend')}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            void postJson('/api/auth/register', {}, 'DELETE');
            onChangeEmail();
          }}
          className="min-h-11 text-start text-accent underline underline-offset-4"
        >
          {t('codeChangeEmail')}
        </button>
      </div>
      <p className="text-sm text-ink-2">{t('codeLink')}</p>
    </AuthCard>
  );
}
