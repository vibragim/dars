'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { formatDuration } from '@/lib/format';
import { onDoneChange, readOne } from '@/lib/progress-store';

type Mark = { positionSec: number; durationSec: number | null; completed: boolean };

/**
 * «Просмотрено» или «Остановились на 12:34» с полоской. У вошедшего данные
 * приходят с сервера, у гостя — с устройства (после загрузки страницы).
 */
export function ProgressMark({
  slug,
  initial,
  local,
}: {
  slug: string;
  initial: Mark | null;
  local: boolean;
}) {
  const t = useTranslations('lectures');
  const [saved, setSaved] = useState<Mark | null>(null);
  // отметили или сняли «Просмотрено» на этой странице: до ответа сервера верим ей
  const [changed, setChanged] = useState<boolean | null>(null);
  useEffect(() => {
    if (!local) return;
    const own = readOne(slug);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- позиция с устройства видна только в браузере
    if (own) setSaved({ positionSec: own.p, durationSec: own.d, completed: own.c });
  }, [slug, local]);
  useEffect(() => onDoneChange((c) => c.slug === slug && setChanged(c.done)), [slug]);

  const mark = changed === false ? null : (saved ?? initial);
  if (changed || mark?.completed) {
    return <span className="text-sm font-semibold text-success">✓ {t('watched')}</span>;
  }
  if (!mark || mark.positionSec < 10) return null;
  return (
    <span className="flex flex-col gap-1">
      <span className="text-sm text-ink-2">
        {t('watchedPart', { time: formatDuration(mark.positionSec) ?? '' })}
      </span>
      {mark.durationSec ? (
        <progress
          value={Math.min(mark.positionSec, mark.durationSec)}
          max={mark.durationSec}
          aria-hidden="true"
          className="h-1 w-full appearance-none overflow-hidden rounded-full bg-line [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent"
        />
      ) : null}
    </span>
  );
}
