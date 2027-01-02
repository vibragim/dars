'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { connectEmbed, type PlayerEvent } from '@/lib/embed-bridge';
import { formatDuration } from '@/lib/format';
import { takeAutoplay } from '@/lib/lesson-tab';
import type { Embed } from '@/server/library';
import { Cover } from '../cover';
import { Icon } from '../icons';
import {
  LessonActions,
  NextUp,
  useLinkStart,
  useNextCountdown,
  useProgressTracker,
  useResume,
  type Initial,
  type Next,
} from './shared';

function srcFor(embed: Embed, start: number): string {
  if (embed.provider === 'youtube') {
    const params = new URLSearchParams({
      autoplay: '1',
      rel: '0',
      playsinline: '1',
      enablejsapi: '1', // события времени и конца через postMessage
      origin: window.location.origin,
    });
    if (start > 0) params.set('start', String(start));
    return `https://www.youtube-nocookie.com/embed/${embed.videoId}?${params}`;
  }
  const url = new URL(embed.src);
  url.searchParams.set('autoplay', '1');
  if (start > 0) url.searchParams.set('t', String(start));
  return url.toString();
}

/**
 * Встроенный плеер урока с «продолжить с места», «Сохранить момент»,
 * «Поделиться с этого места» и «Следующая серия через 5 с».
 * До нажатия «Смотреть» показываем обложку: браузер не обращается к чужим доменам.
 */
export function LessonPlayer({
  embed,
  slug,
  title,
  cover,
  start: fromLink,
  autoplay,
  userId,
  initial,
  next,
  children,
}: {
  /** Название и данные урока — между плеером и кнопками. */
  children?: React.ReactNode;
  embed: Embed;
  slug: string;
  title: string;
  cover: string | null;
  /** ?t= из ссылки; null — продолжить с сохранённого места. */
  start: number | null;
  autoplay: boolean;
  /** null — гость. */
  userId: string | null;
  initial: Initial;
  next: Next | null;
}) {
  const t = useTranslations('lectures');
  const start = useLinkStart(fromLink);
  const [active, setActive] = useState(false);
  const [resumeAt, setResumeAt] = useResume(slug, start, initial, userId);
  const countdown = useNextCountdown(next);
  const tracker = useProgressTracker(slug, userId, countdown.start);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const vertical = embed.vertical;
  const frame = vertical ? 'mx-auto aspect-[9/16] w-full max-w-sm' : 'aspect-video w-full';
  const startAt = start ?? resumeAt ?? 0;

  useEffect(() => {
    // переход «следующая серия»: один раз, не при возврате на вкладку и не после «Назад»
    // eslint-disable-next-line react-hooks/set-state-in-effect -- адрес виден только в браузере
    if (autoplay && takeAutoplay()) setActive(true);
  }, [autoplay]);

  const { onTime, onDuration, onPaused, onEnd, markOpened } = tracker;
  const onEvent = useCallback(
    (e: PlayerEvent) => {
      if (e.kind === 'time') onTime(e.currentTime, e.duration);
      else if (e.kind === 'duration') onDuration(e.duration);
      else if (e.kind === 'paused') onPaused();
      else if (e.kind === 'ended') onEnd();
    },
    [onTime, onDuration, onPaused, onEnd],
  );

  useEffect(() => {
    if (!active || !frameRef.current) return;
    frameRef.current.focus();
    markOpened(startAt);
    return connectEmbed(frameRef.current, embed.provider, onEvent);
    // startAt нужен только в момент запуска
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, embed.provider, onEvent, markOpened]);

  const resumeText =
    resumeAt && start === null ? t('resume', { time: formatDuration(resumeAt) ?? '' }) : null;

  return (
    <div className="flex flex-col gap-4">
      {active ? (
        <iframe
          ref={frameRef}
          data-pin="video"
          src={srcFor(embed, startAt)}
          title={title}
          className={`${frame} rounded-2xl border-0 bg-surface-2`}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <button
          type="button"
          data-pin="video"
          onClick={() => setActive(true)}
          aria-label={`${resumeText ?? t('watch')}: ${title}`}
          className={`${frame} group relative block overflow-hidden rounded-2xl`}
        >
          <Cover src={cover} vertical={vertical} className="size-full" />
          {/* в углу, а не посередине: там на обложке название урока */}
          <span className="absolute inset-x-0 bottom-0 flex p-3 sm:p-5">
            <span className="flex min-h-12 items-center gap-2 rounded-full bg-accent px-5 font-semibold text-on-accent shadow-lg ring-2 ring-bg/70 transition-transform group-hover:scale-105 sm:min-h-14 sm:px-6">
              <Icon name="play" />
              {resumeText ?? t('watch')}
            </span>
          </span>
        </button>
      )}

      {!active && resumeText ? (
        <button
          type="button"
          onClick={() => {
            setResumeAt(null);
            setActive(true);
          }}
          className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('fromStart')}
        </button>
      ) : null}

      {next && countdown.countdown !== null ? (
        <NextUp
          next={next}
          countdown={countdown.countdown}
          onCancel={() => {
            countdown.cancel();
            frameRef.current?.focus();
          }}
        />
      ) : null}

      {children}

      <LessonActions
        slug={slug}
        title={title}
        userId={userId}
        position={() => (active ? tracker.time.current.current : startAt)}
        momentsAvailable={embed.provider !== 'vk'}
        initial={initial}
      />
    </div>
  );
}
