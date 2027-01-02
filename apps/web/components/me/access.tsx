'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { loginHref } from '@/lib/return-to';
import { postJson } from '../auth/api';
import { Notice, PasswordField, SubmitButton, useErrorText } from '../auth/ui';
import { useFocusAfter } from '../use-focus-after';

type Session = { id: string; label: string | null; current: boolean; seen: string };

const card = 'flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5';
const button =
  'min-h-12 shrink-0 rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold aria-disabled:opacity-70';

/** Где открыт аккаунт. «Выйти» действует сразу: вернуться там можно с паролем. */
export function SessionList({ sessions }: { sessions: Session[] }) {
  const t = useTranslations('me.access');
  const router = useRouter();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Сколько раз вышли: после каждого фокус уходит на сообщение, кнопки уже нет. */
  const [done, setDone] = useState(0);
  const doneRef = useFocusAfter<HTMLParagraphElement>(done);
  const others = sessions.filter((s) => !s.current);

  async function end(id: string | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson('/api/me/sessions', { id }, 'DELETE');
    setBusy(false);
    if (!r.ok) {
      if (r.status === 401) return router.push(loginHref('/me/access'));
      return setError(errorText(r.error));
    }
    setDone((n) => n + 1);
    router.refresh();
  }

  return (
    <section className={card}>
      <h2 className="font-serif text-xl font-bold">{t('devices')}</h2>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done > 0 ? (
        <p ref={doneRef} role="status" tabIndex={-1} className="text-success outline-none">
          {t('ended')}
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line">
        {sessions.map((s) => {
          const device = s.label ?? t('unknown');
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="flex min-w-0 flex-col wrap-anywhere">
                <bdi className="font-semibold">{device}</bdi>
                <span className="text-sm text-ink-2">
                  {s.current ? t('current') : t('seen', { date: s.seen })}
                </span>
              </span>
              {s.current ? null : (
                <button
                  type="button"
                  aria-disabled={busy || undefined}
                  aria-label={t('endLabel', { device })}
                  onClick={() => void end(s.id)}
                  className={button}
                >
                  {t('end')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {others.length === 0 ? <p className="text-ink-2">{t('only')}</p> : null}
      {others.length > 0 ? <p className="text-sm text-ink-2">{t('strange')}</p> : null}
      {others.length > 1 ? (
        <button
          type="button"
          aria-disabled={busy || undefined}
          onClick={() => void end(null)}
          className={button}
        >
          {t('endAll')}
        </button>
      ) : null}
    </section>
  );
}

export function ChangePassword({ email }: { email: string | null }) {
  const t = useTranslations('me.access');
  const ta = useTranslations('auth');
  const router = useRouter();
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const doneRef = useFocusAfter<HTMLDivElement>(done);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const r = await postJson('/api/me/password', {
      current: form.get('current'),
      password: form.get('password'),
    });
    setBusy(false);
    if (!r.ok) {
      if (r.status === 401) return router.push(loginHref('/me/access'));
      return setError(errorText(r.error, r.retryAfterSec));
    }
    setDone(true);
    router.refresh();
  }

  return (
    <section className={card}>
      <h2 className="font-serif text-xl font-bold">{t('password')}</h2>
      {done ? (
        <div ref={doneRef} tabIndex={-1} className="outline-none">
          <Notice kind="success">{t('passwordDone')}</Notice>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <p className="text-ink-2">{t('passwordWhat')}</p>
          {error ? <Notice kind="error">{error}</Notice> : null}
          {/* менеджер паролей по этому полю поймёт, чей пароль обновить */}
          <input
            type="text"
            name="username"
            autoComplete="username"
            defaultValue={email ?? ''}
            readOnly
            hidden
          />
          <PasswordField
            label={ta('currentPassword')}
            name="current"
            autoComplete="current-password"
            minLength={1}
          />
          <PasswordField
            label={ta('newPassword')}
            hint={ta('passwordHint')}
            autoComplete="new-password"
          />
          <SubmitButton busy={busy}>{t('passwordSave')}</SubmitButton>
        </form>
      )}
    </section>
  );
}
