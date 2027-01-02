'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';

/**
 * «Цикл завершён» у плейлиста. Состояние кнопки меняется сразу по ответу
 * сервера, не дожидаясь обновления страницы: второе нажатие уже отправляет
 * обратное. Кнопка остаётся той же, поэтому фокус не теряется; что происходит,
 * видно и читается диктором из role="status" (один раз).
 */
export function CycleToggle({
  id,
  title,
  finished,
}: {
  id: string;
  title: string;
  finished: boolean;
}) {
  const t = useTranslations('studio.playlists');
  const router = useRouter();
  const [isFinished, setIsFinished] = useState(finished);
  // страница обновилась (или цикл поменял кто-то ещё) — берём значение с сервера
  const [fromServer, setFromServer] = useState(finished);
  if (finished !== fromServer) {
    setFromServer(finished);
    setIsFinished(finished);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    const next = !isFinished;
    setBusy(true);
    setError(null);
    setDone(null);
    const r = await postJson(`/api/studio/collections/${id}/finished`, { finished: next });
    setBusy(false);
    if (!r.ok) {
      setError(t.has(`errors.${r.error}`) ? t(`errors.${r.error}`) : t('errors.generic'));
      return;
    }
    setIsFinished(next);
    setDone(next ? t('finishedDone', { title }) : t('reopened', { title }));
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => void toggle()}
        aria-disabled={busy || undefined}
        className="min-h-12 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold text-ink aria-disabled:opacity-70"
      >
        {isFinished ? t('reopen') : t('finish')}
        <span className="sr-only"> «{title}»</span>
      </button>
      <p role="status" className="text-sm text-ink-2">
        {busy ? t('saving') : done}
      </p>
      {error ? <Notice kind="error">{error}</Notice> : null}
    </div>
  );
}
