'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { useFocusAfter } from '@/components/use-focus-after';
import { ConfirmButton } from './confirm-button';
import { SECONDARY } from './styles';
import { useActionError } from './use-action-error';

/** «Удалить» на странице урока или плейлиста: в корзину, потом — к списку. */
export function TrashButton({ kind, id }: { kind: 'lesson' | 'playlist'; id: string }) {
  const t = useTranslations('cabinet.trash');
  const router = useRouter();
  const api = kind === 'lesson' ? 'lessons' : 'collections';
  return (
    <ConfirmButton
      danger
      label={t(`${kind}.delete`)}
      question={t(`${kind}.question`)}
      yes={t('yes')}
      run={() => postJson(`/api/studio/${api}/${id}`, {}, 'DELETE')}
      onDone={() => {
        router.push(kind === 'lesson' ? '/studio/materials' : '/studio/playlists');
        router.refresh();
      }}
    />
  );
}

export function RestoreButton({
  kind,
  id,
  title,
}: {
  kind: 'lesson' | 'playlist';
  id: string;
  title: string;
}) {
  const t = useTranslations('cabinet.trash');
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const [error, setError] = useState('');
  const errorText = useActionError();
  const stateRef = useFocusAfter<HTMLParagraphElement>(state === 'done');
  async function restore() {
    if (state === 'busy' || state === 'done') return;
    setState('busy');
    const r = await postJson('/api/studio/trash/restore', { kind, id });
    if (!r.ok) {
      // ролик теперь стоит в другом уроке: вернуть можно, только убрав его оттуда
      const lesson = r.data?.lesson as { title?: string } | undefined;
      setError(
        r.error === 'video_in_use'
          ? t('videoInUse', { title: lesson?.title ?? '' })
          : errorText(r.error, t('failed')),
      );
    }
    setState(r.ok ? 'done' : 'failed');
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      {state === 'done' ? null : (
        <button
          type="button"
          onClick={() => void restore()}
          aria-disabled={state === 'busy' || undefined}
          className={SECONDARY}
        >
          {t('restore')}
          <span className="sr-only"> «{title}»</span>
        </button>
      )}
      <p
        ref={stateRef}
        role="status"
        tabIndex={-1}
        className={`text-sm outline-none ${state === 'failed' ? 'text-danger' : 'text-ink-2'}`}
      >
        {state === 'done' ? t(`${kind}.restored`) : state === 'failed' ? error : ''}
      </p>
    </div>
  );
}
