'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';

/**
 * Приём вопросов: открыт или закрыт — насовсем или до даты (в этот день
 * откроется сам). Даты min и max уже посчитаны по часовому поясу сайта.
 */
export function IntakePanel({
  open,
  until,
  configured,
  min,
  max,
}: {
  open: boolean;
  /** «10 января 2027 г.» — до какой даты закрыт; null — без даты. */
  until: string | null;
  configured: boolean;
  min: string;
  max: string;
}) {
  const t = useTranslations('cabinet.questions.intake');
  const router = useRouter();
  const id = useId();
  const [closing, setClosing] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasClosing = useRef(false);
  useEffect(() => {
    if (closing) dateField.current?.focus();
    else if (wasClosing.current) closeButton.current?.focus();
    wasClosing.current = closing;
  }, [closing]);

  async function save(next: { open: boolean; until: string | null }) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson('/api/studio/question-intake', next, 'PUT');
    setBusy(false);
    if (!r.ok) {
      setError(t.has(`errors.${r.error}`) ? t(`errors.${r.error}`) : t('errors.generic'));
      return;
    }
    wasClosing.current = false;
    setClosing(false);
    setDate('');
    // кнопка, на которой был фокус, сменится другой: фокус — на заголовок блока
    heading.current?.focus();
    router.refresh();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    // недописанную дату браузер отдаёт пустой: без проверки приём закрылся бы насовсем
    if (dateField.current?.validity.badInput) {
      setError(t('errors.incomplete_date'));
      dateField.current.focus();
      return;
    }
    void save({ open: false, until: date || null });
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
    >
      <h2
        ref={heading}
        id={`${id}-title`}
        tabIndex={-1}
        className="font-serif text-xl font-bold outline-none"
      >
        {t('title')}
      </h2>
      {/* без ключа вопросы не принимаются, даже если приём «открыт»: говорим одно */}
      <p role="status" className={configured ? undefined : 'text-danger'}>
        {!configured
          ? t('notConfigured')
          : open
            ? t('open')
            : until
              ? t('closedUntil', { date: until })
              : t('closed')}
      </p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {open ? (
        closing ? (
          <form onSubmit={submit} noValidate className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <label htmlFor={`${id}-date`} className="font-semibold">
                {t('until')}
              </label>
              <input
                ref={dateField}
                id={`${id}-date`}
                type="date"
                min={min}
                max={max}
                value={date}
                onChange={(event) => setDate(event.target.value)}
                aria-describedby={`${id}-hint`}
                className="min-h-12 self-start rounded-xl border border-field bg-surface px-4 text-ink"
              />
              <p id={`${id}-hint`} className="text-sm text-ink-2">
                {t('untilHint')}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
                {busy ? t('saving') : t('confirmClose')}
              </button>
              <button type="button" onClick={() => setClosing(false)} className={SECONDARY}>
                {t('cancel')}
              </button>
            </div>
          </form>
        ) : (
          <button
            ref={closeButton}
            type="button"
            onClick={() => {
              setError(null);
              setClosing(true);
            }}
            className={`${SECONDARY} self-start`}
          >
            {t('close')}
          </button>
        )
      ) : (
        <button
          type="button"
          onClick={() => void save({ open: true, until: null })}
          aria-disabled={busy || undefined}
          className={`${PRIMARY} self-start`}
        >
          {busy ? t('saving') : t('reopen')}
        </button>
      )}
    </section>
  );
}
