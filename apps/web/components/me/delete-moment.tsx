'use client';

import { useRouter } from 'next/navigation';
import { useState, type MouseEvent } from 'react';
import { loginHref } from '@/lib/return-to';
import { postJson } from '../auth/api';

export function DeleteMoment({
  id,
  label,
  failedText,
}: {
  id: string;
  label: string;
  failedText: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function remove(event: MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    const row = event.currentTarget.closest('li');
    setBusy(true);
    setFailed(false);
    const r = await postJson(`/api/bookmarks/${id}`, {}, 'DELETE');
    if (!r.ok && r.status === 401) return router.push(loginHref('/me/moments'));
    // уже удалён в другой вкладке — тоже годится
    if (!r.ok && r.status !== 404) {
      setBusy(false);
      setFailed(true);
      return;
    }
    // строка пропадёт вместе с кнопкой: фокус — на соседнюю, а у последней — на заголовок
    const near = row?.nextElementSibling ?? row?.previousElementSibling;
    (near?.querySelector('button') ?? document.querySelector('h1'))?.focus();
    router.refresh();
  }

  return (
    <>
      <button
        type="button"
        aria-disabled={busy || undefined}
        aria-label={label}
        onClick={(e) => void remove(e)}
        className="grid size-12 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-surface-2"
      >
        <span aria-hidden="true">✕</span>
      </button>
      {failed ? (
        <p role="alert" className="basis-full text-sm text-danger">
          {failedText}
        </p>
      ) : null}
    </>
  );
}
