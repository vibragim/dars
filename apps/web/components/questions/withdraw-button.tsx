'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { SECONDARY } from '@/components/cabinet/styles';

const DANGER =
  'flex min-h-12 items-center justify-center rounded-2xl border border-danger bg-surface px-5 py-2.5 text-center font-semibold text-danger aria-disabled:opacity-70';

/**
 * «Удалить вопрос», пока на него не ответили: сначала переспрашиваем. После
 * удаления карточки с кнопкой больше нет: страница показывает «Вопрос удалён»
 * (?removed=…), и фокус переходит на эту строку.
 */
export function WithdrawButton({ id }: { id: string }) {
  const t = useTranslations('questions.my');
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (asking) box.current?.focus();
    else if (back.current) button.current?.focus();
    back.current = asking;
  }, [asking]);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const r = await postJson(`/api/questions/${id}`, {}, 'DELETE');
    if (!r.ok) {
      setBusy(false);
      setFailed(true);
      return;
    }
    // кнопка остаётся занятой до обновления: второй щелчок не отправит запрос снова
    back.current = false;
    router.replace(`/questions/my?removed=${Date.now()}`, { scroll: false });
  }

  if (!asking) {
    return (
      <button
        ref={button}
        type="button"
        onClick={() => setAsking(true)}
        className={`${SECONDARY} self-start`}
      >
        {t('withdraw')}
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface-2 p-4">
      <p ref={box} tabIndex={-1} className="font-semibold outline-none">
        {t('withdrawQuestion')}
      </p>
      {failed ? <Notice kind="error">{t('withdrawError')}</Notice> : null}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void confirm()}
          aria-disabled={busy || undefined}
          className={DANGER}
        >
          {busy ? t('removing') : t('withdrawYes')}
        </button>
        <button type="button" onClick={() => setAsking(false)} className={SECONDARY}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}
