'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { focusStateAfterRefresh } from './state-line';

/**
 * Привязать вопрос к опубликованному ответу по его номеру на сайте (/q/номер).
 * Перед привязкой переспрашиваем и даём открыть ответ: по ошибке в номере автор
 * увидел бы чужой ответ.
 */
export function LinkByNumber({ questionId }: { questionId: string }) {
  const t = useTranslations('cabinet.questions.question');
  const tc = useTranslations('cabinet');
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState('');
  const [asking, setAsking] = useState<number | null>(null);
  /** Вопрос найденного ответа: видно, тот ли это ответ. */
  const [found, setFound] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLParagraphElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (asking !== null) box.current?.focus();
    else if (back.current) field.current?.focus();
    back.current = asking !== null;
  }, [asking]);

  const errorText = (code: string) =>
    t.has(`errors.${code}`)
      ? t(`errors.${code}`)
      : tc.has(`actionErrors.${code}`)
        ? tc(`actionErrors.${code}`)
        : tc('actionErrors.generic');

  async function ask(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const number = Number(value);
    if (value === '' || !Number.isSafeInteger(number) || number < 1) {
      setError(t(value === '' ? 'numberRequired' : 'errors.answer_not_found'));
      field.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    const r = await postJson(`/api/studio/questions/${questionId}`, { action: 'find', number });
    setBusy(false);
    if (!r.ok) {
      setError(errorText(r.error));
      field.current?.focus();
      return;
    }
    setFound(String(r.data.questionText ?? ''));
    setAsking(number);
  }

  async function link() {
    if (busy || asking === null) return;
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/studio/questions/${questionId}`, {
      action: 'link',
      number: asking,
    });
    if (r.ok) {
      // форма исчезнет вместе с «новым» вопросом: фокус — на его новом состоянии
      focusStateAfterRefresh();
      router.refresh();
      return;
    }
    setBusy(false);
    setError(errorText(r.error));
  }

  if (asking !== null) {
    const n = { number: String(asking) };
    return (
      <div className="flex flex-col gap-3">
        <p ref={box} tabIndex={-1} className="font-semibold outline-none">
          {t('linkQuestion', n)}
        </p>
        <p dir="auto" className="wrap-anywhere">
          {found}
        </p>
        <a
          href={`/q/${asking}`}
          target="_blank"
          rel="noopener"
          className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('linkPreview', n)}
          <span className="sr-only"> {t('newTab')}</span>
        </a>
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void link()}
            aria-disabled={busy || undefined}
            className={PRIMARY}
          >
            {busy ? tc('saving') : t('linkYes')}
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setAsking(null);
            }}
            className={SECONDARY}
          >
            {tc('cancel')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={ask} noValidate className="flex flex-col gap-2">
      <label htmlFor={`${id}-number`} className="font-semibold">
        {t('numberLabel')}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          ref={field}
          id={`${id}-number`}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={9}
          value={value}
          onChange={(event) => {
            setValue(event.target.value.replace(/\D/g, ''));
            setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="min-h-12 w-32 rounded-xl border border-field bg-surface px-4 text-ink"
        />
        <button type="submit" aria-disabled={busy || undefined} className={SECONDARY}>
          {t('linkSubmit')}
        </button>
      </div>
      {error ? (
        <div id={`${id}-error`}>
          <Notice kind="error">{error}</Notice>
        </div>
      ) : null}
    </form>
  );
}
