'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { listPlace, type ListPlace } from '@/lib/list-place';
import { readAll } from '@/lib/progress-store';
import { Icon } from './icons';
import Link from './link';

export type ListLesson = { slug: string; number: number; title: string };

/**
 * «Начать с первого урока» или «Продолжить» на странице плейлиста и сколько уже
 * просмотрено: в цикле из 86 уроков своё место иначе приходится искать глазами.
 * У вошедшего место считает сервер (place), у гостя — эта страница по записям на
 * устройстве (lessons).
 */
export function ListStart({
  listSlug,
  place,
  lessons,
}: {
  listSlug: string;
  place: ListPlace<ListLesson>;
  /** Только гостю: весь список по порядку. */
  lessons: readonly ListLesson[] | null;
}) {
  const t = useTranslations('lectures.list');
  const [mine, setMine] = useState(place);
  useEffect(() => {
    if (!lessons) return;
    const saved = readAll();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- место гостя есть только на устройстве
    setMine(
      listPlace(lessons, (slug) => {
        const m = saved[slug];
        return m ? { completed: m.c, positionSec: m.p, at: m.t } : null;
      }),
    );
  }, [lessons]);
  const { done, total, target } = lessons ? mine : place;
  const fresh = done === 0 && !target?.started;
  return (
    <div className="flex flex-col gap-3">
      {target ? (
        <Link
          href={`/l/${target.item.slug}?list=${listSlug}`}
          className="flex min-h-14 items-center gap-3 rounded-2xl bg-accent px-5 py-2.5 text-on-accent sm:self-start"
        >
          <Icon name="play" className="shrink-0" />
          <span className="flex min-w-0 flex-col">
            <span className="font-semibold">
              {fresh ? t('start') : t('continue', { number: target.number })}
            </span>
            {fresh ? null : (
              <span className="line-clamp-1 text-sm">
                <bdi>{target.item.title}</bdi>
              </span>
            )}
          </span>
        </Link>
      ) : null}
      {done > 0 ? (
        <div className="flex max-w-md flex-col gap-1">
          <p className={`text-sm ${target ? 'text-ink-2' : 'font-semibold text-success'}`}>
            {target ? t('done', { done, total }) : `✓ ${t('allDone')}`}
          </p>
          {target ? (
            <progress
              value={done}
              max={total}
              aria-hidden="true"
              className="h-1 w-full appearance-none overflow-hidden rounded-full bg-line [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
