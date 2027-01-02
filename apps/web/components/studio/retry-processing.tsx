'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { SECONDARY } from '@/components/cabinet/styles';
import { useActionError } from '@/components/cabinet/use-action-error';
import { focusLessonState } from './lesson-actions';

/** Обработать тот же аудиофайл ещё раз: файл уже на сервере, загружать не нужно. */
export function RetryProcessing({ id }: { id: string }) {
  const t = useTranslations('studio');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const errorText = useActionError();

  async function retry() {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const r = await postJson(`/api/studio/lessons/${id}/retry`, {});
    setBusy(false);
    // уже в очереди (нажали в другой вкладке) — страница покажет это сама
    if (r.ok || r.error === 'nothing_to_retry') {
      focusLessonState();
      router.refresh();
    } else setFailed(errorText(r.error, t('retryFailed')));
  }

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={() => void retry()}
        aria-disabled={busy || undefined}
        className={`${SECONDARY} self-start`}
      >
        {t('retryFile')}
      </button>
      {failed ? <Notice kind="error">{failed}</Notice> : null}
    </div>
  );
}
