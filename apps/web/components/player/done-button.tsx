'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { forget, onDoneChange, readOne, record, type SavedPlace } from '@/lib/progress-store';
import { Icon } from '../icons';

/**
 * «Отметить просмотренным» (ADR 0034). Урок в Telegram и плеер VK не сообщают
 * сайту, что их дослушали, а часть уроков человек видел ещё до сайта. Повторное
 * нажатие снимает отметку. У гостя она хранится на устройстве, как и место.
 */
export function DoneButton({
  slug,
  userId,
  initial,
}: {
  slug: string;
  /** null — гость. */
  userId: string | null;
  /** Место и отметка с сервера; у гостя — null. */
  initial: SavedPlace | null;
}) {
  const t = useTranslations('lectures');
  const router = useRouter();
  const [done, setDone] = useState(initial?.completed ?? false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- отметка с устройства видна только в браузере
    if (readOne(slug, userId)?.c) setDone(true);
    // дослушали до конца — кнопка меняется сама
    return onDoneChange((c) => c.slug === slug && setDone(c.done));
  }, [slug, userId]);

  async function toggle() {
    if (busy) return;
    setFailed(false);
    if (done) {
      setBusy(true);
      const ok = await forget(slug, userId);
      setBusy(false);
      if (!ok) return setFailed(true);
    } else {
      // место и длительность не трогаем: меняется только отметка
      const own = readOne(slug, userId);
      record(slug, own?.p ?? initial?.positionSec ?? 0, own?.d ?? null, {
        owner: userId,
        completed: true,
      });
      setDone(true);
    }
    // «Продолжить» и счёт плейлиста по кнопке «Назад» — уже с этой отметкой
    router.refresh();
  }

  return (
    <div className="flex max-w-full flex-col gap-1">
      <button
        type="button"
        onClick={toggle}
        aria-pressed={done}
        aria-disabled={busy}
        className={`flex min-h-12 max-w-full items-center gap-2 self-start rounded-2xl border bg-surface px-4 py-2 text-start font-semibold ${
          done ? 'border-success text-success' : 'border-line'
        }`}
      >
        <Icon name="check" className="shrink-0" />
        {done ? t('watched') : t('markWatched')}
      </button>
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {t('markFailed')}
        </p>
      ) : null}
    </div>
  );
}
