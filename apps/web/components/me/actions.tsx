'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { encode } from 'uqr';
import { loginHref } from '@/lib/return-to';
import { useFocusAfter } from '../use-focus-after';
import { postJson } from '../auth/api';
import { logout } from '../auth/logout';
import { Field, Notice, SubmitButton, useErrorText } from '../auth/ui';

export function LogoutButton() {
  const t = useTranslations('me');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={async () => {
          if (busy) return;
          setBusy(true);
          setFailed(false);
          const r = await logout();
          if (!r.ok) {
            // человек всё ещё в аккаунте: уйти на Главную значило бы обмануть его
            setBusy(false);
            setFailed(true);
            return;
          }
          router.replace('/');
          router.refresh();
        }}
        className="min-h-12 rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold aria-disabled:opacity-70"
      >
        {t('logout')}
      </button>
      {failed ? <Notice kind="error">{t('logoutFailed')}</Notice> : null}
    </div>
  );
}

export function TelegramLink() {
  const t = useTranslations('me');
  const errorText = useErrorText();
  const [state, setState] = useState<{ url: string } | 'error' | 'off' | null>(null);
  const router = useRouter();
  const linkRef = useFocusAfter<HTMLAnchorElement>(typeof state === 'object' && state);
  async function start() {
    const result = await postJson('/api/me/telegram', {});
    if (!result.ok && result.status === 401) return router.push(loginHref('/me'));
    if (result.ok && typeof result.data.url === 'string') setState({ url: result.data.url });
    else setState(!result.ok && result.status === 503 ? 'off' : 'error');
  }
  if (state && typeof state === 'object') {
    return (
      <div className="flex flex-col gap-2">
        <p>{t('telegramOpen')}</p>
        <a
          ref={linkRef}
          href={state.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center self-start wrap-anywhere text-accent underline underline-offset-4"
        >
          {state.url}
        </a>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={start}
        className="min-h-12 rounded-2xl border border-line bg-surface px-5 py-2.5 text-start font-semibold"
      >
        {t('linkTelegram')}
      </button>
      {state === 'off' ? <p className="text-ink-2">{t('telegramNotConfigured')}</p> : null}
      {state === 'error' ? <Notice kind="error">{errorText('generic')}</Notice> : null}
    </div>
  );
}

/** QR-код рисуем сами: ключ не уходит ни на какой посторонний сервис. */
function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { border: 2 });
  const path = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="w-full max-w-64 self-center rounded-xl bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}

/** Коды восстановления: скопировать или сохранить файлом. */
function SaveCodes({ codes }: { codes: string[] }) {
  const t = useTranslations('me');
  const [note, setNote] = useState('');
  const text = codes.join('\n');
  function download() {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
    setNote(t('mfaCodesDownloaded'));
  }
  async function copy() {
    const ok = await navigator.clipboard
      ?.writeText(text)
      .then(() => true)
      .catch(() => false);
    setNote(t(ok ? 'mfaCodesCopied' : 'mfaCodesCopyFailed'));
  }
  const cls = 'min-h-12 rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void copy()} className={cls}>
          {t('mfaCopyCodes')}
        </button>
        <button type="button" onClick={download} className={cls}>
          {t('mfaDownloadCodes')}
        </button>
      </div>
      <p role="status" className="text-sm text-ink-2 empty:sr-only">
        {note}
      </p>
    </div>
  );
}

/** Устройства, где код не спрашивают: список и «забыть все». */
export function TrustedDevices({ devices }: { devices: Array<{ label: string; used: string }> }) {
  const t = useTranslations('me');
  const router = useRouter();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const doneRef = useFocusAfter<HTMLParagraphElement>(done);
  if (done) {
    return (
      <p ref={doneRef} role="status" tabIndex={-1} className="text-ink-2 outline-none">
        {t('devicesForgotten')}
      </p>
    );
  }
  if (devices.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('devices')}</h3>
      <ul className="flex flex-col gap-1">
        {devices.map((d, i) => (
          <li key={i}>
            {d.label}{' '}
            <span className="text-sm text-ink-2">· {t('deviceUsed', { date: d.used })}</span>
          </li>
        ))}
      </ul>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={async () => {
          if (busy) return;
          setBusy(true);
          const r = await postJson('/api/auth/devices', {}, 'DELETE');
          setBusy(false);
          if (!r.ok) return setError(errorText(r.error));
          setDone(true);
          router.refresh();
        }}
        className="min-h-12 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold"
      >
        {t('forgetDevices')}
      </button>
    </div>
  );
}

/** Коды восстановления: показываются один раз, поэтому сразу скопировать или сохранить. */
function CodesList({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useTranslations('me');
  const ref = useFocusAfter<HTMLParagraphElement>(codes);
  return (
    <>
      <p ref={ref} tabIndex={-1} className="outline-none">
        {t('mfaRecoveryCodes')}
      </p>
      <ol className="grid grid-cols-1 gap-2 font-mono min-[420px]:grid-cols-2" dir="ltr">
        {codes.map((c) => (
          <li
            key={c}
            className="rounded-lg bg-surface-2 px-3 py-2 text-center whitespace-nowrap tabular-nums"
          >
            {c}
          </li>
        ))}
      </ol>
      <SaveCodes codes={codes} />
      <button
        type="button"
        onClick={onDone}
        className="min-h-12 rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
      >
        {t('mfaContinue')}
      </button>
    </>
  );
}

/** Новые коды восстановления, если прежние потеряли, истратили или не увидели. */
export function RenewCodes() {
  const t = useTranslations('me');
  const tAuth = useTranslations('auth');
  const errorText = useErrorText();
  const [open, setOpen] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hintRef = useFocusAfter<HTMLParagraphElement>(open);

  async function renew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const code = String(new FormData(event.currentTarget).get('code') ?? '').replace(/\s/g, '');
    const r = await postJson('/api/auth/mfa/codes', { code });
    setBusy(false);
    if (r.ok && Array.isArray(r.data.recoveryCodes)) setCodes(r.data.recoveryCodes.map(String));
    else setError(errorText(r.ok ? 'generic' : r.error));
  }

  if (codes) {
    return (
      <CodesList
        codes={codes}
        onDone={() => {
          setCodes(null);
          setOpen(false);
        }}
      />
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-12 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 text-start font-semibold"
      >
        {t('mfaNewCodes')}
      </button>
    );
  }
  return (
    <form onSubmit={renew} className="flex flex-col gap-3">
      <p ref={hintRef} tabIndex={-1} className="outline-none">
        {t('mfaNewCodesHint')}
      </p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Field
        label={tAuth('mfaCode')}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        required
      />
      <SubmitButton busy={busy}>{t('mfaNewCodesGet')}</SubmitButton>
    </form>
  );
}

/** Настройка TOTP для команды: ссылка otpauth:// и ключ, затем код, затем коды восстановления. */
export function MfaSetup({ next }: { next: string | null }) {
  const t = useTranslations('me');
  const router = useRouter();
  const tAuth = useTranslations('auth');
  const errorText = useErrorText();
  const [setup, setSetup] = useState<{ uri: string; secret: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stepsRef = useFocusAfter<HTMLOListElement>(setup);

  async function begin() {
    setBusy(true);
    const result = await postJson('/api/auth/mfa/setup', {});
    setBusy(false);
    const uri = result.ok ? result.data.otpauthUri : null;
    if (typeof uri === 'string' && uri.startsWith('otpauth://')) {
      setSetup({ uri, secret: new URL(uri).searchParams.get('secret') ?? '' });
    } else {
      setError(errorText(result.ok ? 'generic' : result.error));
      if (!result.ok && result.error === 'already_enabled') router.refresh();
    }
  }
  async function enable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const code = String(new FormData(event.currentTarget).get('code') ?? '').replace(/\s/g, '');
    const result = await postJson('/api/auth/mfa/enable', { code });
    setBusy(false);
    if (result.ok && Array.isArray(result.data.recoveryCodes))
      setCodes(result.data.recoveryCodes.map(String));
    else {
      const problem = result.ok ? 'generic' : result.error;
      setError(errorText(problem));
      // ключ сменили в другой вкладке: начинают снова, кнопка должна быть на экране
      if (problem === 'not_started') setSetup(null);
      // защита уже включена (ответ не дошёл): страница покажет, где взять новые коды
      if (problem === 'already_enabled') router.refresh();
    }
  }

  if (codes) {
    return (
      <div className="flex flex-col gap-3">
        <Notice kind="success">{t('mfaEnabled')}</Notice>
        <CodesList
          codes={codes}
          onDone={() => {
            if (next) router.replace(next);
            router.refresh();
          }}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p>{t('mfaRequired')}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {!setup ? (
        <button
          type="button"
          onClick={begin}
          disabled={busy}
          className="min-h-12 rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
        >
          {t('mfaSetup')}
        </button>
      ) : (
        <form onSubmit={enable} className="flex flex-col gap-3">
          <ol
            ref={stepsRef}
            tabIndex={-1}
            className="flex list-decimal flex-col gap-2 ps-5 outline-none"
          >
            <li>{t('mfaStep1')}</li>
            <li>{t('mfaStep2')}</li>
            <li>{t('mfaStep3')}</li>
          </ol>
          <QrCode text={setup.uri} label={t('mfaQr')} />
          <a
            href={setup.uri}
            className="flex min-h-12 items-center justify-center rounded-2xl border border-line bg-surface px-5 py-2.5 text-center font-semibold"
          >
            {t('mfaOpenApp')}
          </a>
          <details>
            <summary className="min-h-11 py-2 cursor-pointer text-accent">{t('mfaManual')}</summary>
            <p className="mt-2 text-sm text-ink-2">{t('mfaKey')}</p>
            <code className="mt-1 block rounded bg-surface-2 px-3 py-2 wrap-anywhere" dir="ltr">
              {setup.secret.match(/.{1,4}/g)?.join(' ')}
            </code>
          </details>
          <Field
            label={tAuth('mfaCode')}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            required
          />
          <SubmitButton busy={busy}>{tAuth('mfaButton')}</SubmitButton>
        </form>
      )}
    </div>
  );
}

/** Ввод кода TOTP (или кода восстановления) после входа по паролю. */
export function MfaVerify({ next }: { next: string | null }) {
  const t = useTranslations('auth');
  const router = useRouter();
  const errorText = useErrorText();
  const [recovery, setRecovery] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    const result = await postJson(
      '/api/auth/mfa/verify',
      recovery ? { recoveryCode: value } : { code: value.replace(/\s/g, ''), remember },
    );
    if (result.ok) {
      if (next) router.replace(next);
      router.refresh();
      return;
    }
    setBusy(false);
    setError(errorText(result.error, result.retryAfterSec));
  }
  return (
    <div className="flex flex-col gap-3">
      <p>{t('mfaHint')}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <form onSubmit={onSubmit} className="flex flex-col gap-3">
        <Field
          key={recovery ? 'r' : 'c'}
          label={recovery ? t('mfaRecovery') : t('mfaCode')}
          name="code"
          required
          autoFocus={recovery}
          autoComplete="one-time-code"
          {...(recovery
            ? { maxLength: 32 }
            : { inputMode: 'numeric' as const, pattern: '[0-9 ]{6,7}' })}
        />
        {recovery ? null : (
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="size-5 shrink-0 accent-accent"
            />
            <span>{t('mfaRemember')}</span>
          </label>
        )}
        <SubmitButton busy={busy}>{t('mfaButton')}</SubmitButton>
      </form>
      {!recovery ? (
        <button
          type="button"
          onClick={() => setRecovery(true)}
          className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('mfaUseRecovery')}
        </button>
      ) : null}
    </div>
  );
}
