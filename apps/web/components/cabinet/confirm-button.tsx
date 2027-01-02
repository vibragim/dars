'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { ApiResult } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { PRIMARY, SECONDARY } from './styles';

const DANGER =
  'flex min-h-12 items-center justify-center rounded-2xl border border-danger bg-surface px-5 py-2.5 text-center font-semibold text-danger aria-disabled:opacity-70';

/**
 * Действие с вопросом: сначала кнопка, потом на её месте вопрос и «Да» / «Отмена».
 * Фокус переходит на вопрос и возвращается на кнопку, поэтому с клавиатуры и с
 * экранным диктором понятно, что происходит.
 */
export function ConfirmButton({
  label,
  name,
  question,
  yes,
  danger = false,
  primary = false,
  run,
  onDone,
  errorText,
}: {
  label: string;
  /** К чему относится кнопка — для диктора, когда одинаковых несколько. */
  name?: string;
  question: string;
  yes: string;
  danger?: boolean;
  primary?: boolean;
  run: () => Promise<ApiResult>;
  onDone: (data: Record<string, unknown>) => void;
  /** Свой текст для кода ошибки этого экрана; null — общий из cabinet.actionErrors. */
  errorText?: (code: string) => string | null;
}) {
  const t = useTranslations('cabinet');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (asking) {
      box.current?.focus({ preventScroll: true });
      // видны должны быть и кнопки под вопросом, а не только он сам
      box.current?.parentElement?.scrollIntoView({ block: 'nearest' });
    } else if (back.current) button.current?.focus();
    back.current = asking;
  }, [asking]);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await run();
    setBusy(false);
    if (r.ok) {
      setAsking(false);
      onDone(r.data);
    } else {
      setError(
        errorText?.(r.error) ??
          (t.has(`actionErrors.${r.error}`)
            ? t(`actionErrors.${r.error}`)
            : t('actionErrors.generic')),
      );
    }
  }

  if (!asking) {
    return (
      <button
        ref={button}
        type="button"
        onClick={() => {
          setError(null);
          setAsking(true);
        }}
        className={`${danger ? DANGER : primary ? PRIMARY : SECONDARY} self-start`}
      >
        {label}
        {name ? <span className="sr-only"> «{name}»</span> : null}
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4">
      <p ref={box} tabIndex={-1} className="font-semibold outline-none">
        {question}
      </p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void confirm()}
          aria-disabled={busy || undefined}
          className={danger ? DANGER : PRIMARY}
        >
          {busy ? t('saving') : yes}
        </button>
        <button type="button" onClick={() => setAsking(false)} className={SECONDARY}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}
