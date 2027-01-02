'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { useActionError } from './use-action-error';

type Status = 'draft' | 'review' | 'scheduled' | 'published' | 'archived';

/**
 * Состояние урока и «Показать» / «Скрыть» прямо в списке. Список после нажатия
 * не обновляем: урок остаётся на месте, видно, что вышло, и можно передумать.
 */
export function LessonToggle({
  id,
  title,
  initial,
  canShow,
  seen,
}: {
  id: string;
  title: string;
  initial: Status;
  /** Показать можно только урок, которому есть что проиграть. */
  canShow: boolean;
  /** Версия урока на экране: покажется только она (ADR 0025). */
  seen: string;
}) {
  const t = useTranslations('cabinet.lesson');
  const ts = useTranslations('studio.status');
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const errorText = useActionError();
  // файл с ошибкой показать нельзя, но можно убрать с глаз
  const hide = status === 'published' || (!canShow && status !== 'archived');

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    const r = hide
      ? await postJson(`/api/studio/lessons/${id}/unpublish`, {})
      : await postJson(`/api/studio/lessons/${id}/publish`, { seen });
    setBusy(false);
    if (r.ok) setStatus(hide ? 'archived' : 'published');
    else {
      setFailed(errorText(r.error, t('error')));
      if (r.error === 'changed') router.refresh();
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <span role="status" className={`text-sm ${failed ? 'text-danger' : 'text-ink-2'}`}>
        {failed ?? ts(status)}
      </span>
      {hide || canShow ? (
        <button
          type="button"
          onClick={() => void toggle()}
          aria-disabled={busy || undefined}
          className={`min-h-11 rounded-xl border px-4 text-sm font-semibold aria-disabled:opacity-70 ${
            hide ? 'border-line bg-surface text-ink' : 'border-accent bg-accent text-on-accent'
          }`}
        >
          {t(!hide ? 'show' : status === 'published' ? 'hide' : 'dismiss')}
          <span className="sr-only"> «{title}»</span>
        </button>
      ) : null}
    </div>
  );
}
