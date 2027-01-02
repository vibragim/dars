'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { useFocusAfter } from '@/components/use-focus-after';
import { PRIMARY } from './styles';
import { useActionError } from './use-action-error';

/** Плейлист помощника закрыт, пока его не откроет преподаватель. */
export function ShowPlaylist({ id, title }: { id: string; title: string }) {
  const t = useTranslations('cabinet.playlist');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'hidden' | 'shown' | 'failed'>('hidden');
  const [error, setError] = useState('');
  const errorText = useActionError();
  const stateRef = useFocusAfter<HTMLParagraphElement>(state === 'shown');
  async function show() {
    if (busy) return;
    setBusy(true);
    const r = await postJson(`/api/studio/collections/${id}/show`, {});
    setBusy(false);
    if (!r.ok) setError(errorText(r.error, t('showFailed')));
    setState(r.ok ? 'shown' : 'failed');
  }
  return (
    <div className="flex flex-col gap-2">
      {state === 'shown' ? null : (
        <button
          type="button"
          onClick={() => void show()}
          aria-disabled={busy || undefined}
          className={`${PRIMARY} self-start`}
        >
          {t('show')}
          <span className="sr-only"> «{title}»</span>
        </button>
      )}
      <p ref={stateRef} role="status" tabIndex={-1} className="text-sm text-ink-2 outline-none">
        {state === 'shown' ? t('shown') : state === 'failed' ? error : t('hiddenNow')}
      </p>
    </div>
  );
}
