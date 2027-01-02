'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { formatDuration } from '@/lib/format';
import { takeAutoplay } from '@/lib/lesson-tab';
import { Icon } from '../icons';
import {
  buttonClass,
  LessonActions,
  NextUp,
  useLinkStart,
  useNextCountdown,
  useProgressTracker,
  useResume,
  type Initial,
  type Next,
} from './shared';

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const SPEED_KEY = 'it:speed';
const SLEEP_OPTIONS = ['off', '15', '30', '60', 'end'] as const;
type Sleep = (typeof SLEEP_OPTIONS)[number];

function savedSpeed(): number {
  try {
    const v = Number(window.localStorage.getItem(SPEED_KEY));
    return (SPEEDS as readonly number[]).includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

/** defaultPlaybackRate тоже: при загрузке файла браузер сбрасывает скорость к нему. */
function applyRate(audio: HTMLAudioElement | null, rate: number) {
  if (!audio) return;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
}

const clock = (sec: number) => formatDuration(Math.max(0, Math.floor(sec))) ?? '0:00';

/**
 * Свой аудиоплеер урока: продолжение с места, перемотка, скорость
 * (запоминается на устройстве), таймер сна, «Скачать», управление с экрана
 * блокировки и наушников (Media Session), «Следующая серия через 5 с».
 * Играет и с выключенным экраном, пока страница открыта.
 */
export function AudioPlayer({
  slug,
  title,
  src,
  durationSec,
  artist,
  artwork,
  start: fromLink,
  autoplay,
  userId,
  initial,
  next,
  children,
}: {
  slug: string;
  title: string;
  src: string;
  durationSec: number | null;
  /** Имя сайта — для экрана блокировки. */
  artist: string;
  artwork: string;
  start: number | null;
  autoplay: boolean;
  userId: string | null;
  initial: Initial;
  next: Next | null;
  children?: React.ReactNode;
}) {
  const t = useTranslations('lectures');
  const start = useLinkStart(fromLink);
  const ids = { seek: useId(), sleep: useId() };
  const audioRef = useRef<HTMLAudioElement>(null);
  const playRef = useRef<HTMLButtonElement>(null);
  const [resumeAt, setResumeAt] = useResume(slug, start, initial, userId);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState<number | null>(durationSec);
  const [speed, setSpeed] = useState(1);
  const [sleep, setSleep] = useState<Sleep>('off');
  const [sleepUntil, setSleepUntil] = useState<number | null>(null);
  const [sleepLeftSec, setSleepLeftSec] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const sleepRef = useRef<Sleep>('off');
  const countdown = useNextCountdown(next);
  const tracker = useProgressTracker(slug, userId, () => {
    if (sleepRef.current === 'end') {
      setSleep('off'); // таймер «до конца урока» сработал: дальше не продолжаем
      return;
    }
    countdown.start();
  });
  const startAt = start ?? resumeAt ?? 0;

  useEffect(() => {
    sleepRef.current = sleep;
  }, [sleep]);

  useEffect(() => {
    const rate = savedSpeed();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- скорость с устройства видна только в браузере
    setSpeed(rate);
    applyRate(audioRef.current, rate);
    // файл не открылся ещё до того, как страница ожила: события об ошибке уже не будет
    if (audioRef.current?.error) setFailed(true);
  }, []);

  async function play(from?: number) {
    const audio = audioRef.current;
    if (!audio) return;
    const at = started ? audio.currentTime : (from ?? startAt);
    // после ошибки загрузки браузер сам файл больше не запрашивает: начинаем заново с того же места
    const broken = audio.error !== null;
    if (broken) audio.load();
    if (!started) {
      tracker.markOpened(at);
      setStarted(true);
    }
    if (at > 0 && (broken || !started)) audio.currentTime = at;
    setFailed(false);
    await audio.play().catch((error: unknown) => {
      setPlaying(false);
      // NotAllowedError — браузер запретил автозапуск, AbortError — успели нажать «Пауза»
      const name = error instanceof DOMException ? error.name : '';
      if (name !== 'NotAllowedError' && name !== 'AbortError') setFailed(true);
    });
  }

  // переход «следующая серия» — сразу играть (после жеста пользователя браузер разрешит),
  // один раз: не при возврате на вкладку и не после «Назад»
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- автозапуск следующей серии
    if (autoplay && takeAutoplay()) void play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplay]);

  function seek(to: number) {
    const audio = audioRef.current;
    if (!audio) return;
    const max = audio.duration || duration || to;
    audio.currentTime = Math.min(Math.max(0, to), max);
    if (!started) {
      tracker.markOpened(audio.currentTime);
      setStarted(true);
    }
  }

  // Обработчики экрана блокировки создаются один раз и вызывают свежие функции через ref.
  const actions = useRef({ play, seek, next: countdown.start });
  useEffect(() => {
    actions.current = { play, seek, next: countdown.start };
  });

  function changeSpeed() {
    const i = SPEEDS.indexOf(speed as (typeof SPEEDS)[number]);
    const rate = SPEEDS[(i + 1) % SPEEDS.length]!;
    setSpeed(rate);
    applyRate(audioRef.current, rate);
    try {
      window.localStorage.setItem(SPEED_KEY, String(rate));
    } catch {
      // без хранилища скорость просто не запомнится
    }
  }

  function changeSleep(value: Sleep) {
    setSleep(value);
    const minutes = value === 'off' || value === 'end' ? null : Number(value);
    setSleepUntil(minutes ? Date.now() + minutes * 60_000 : null);
    setSleepLeftSec(minutes ? minutes * 60 : null);
  }

  // Таймер сна по минутам: пауза в срок; оставшееся время обновляется раз в секунду.
  useEffect(() => {
    if (sleepUntil === null) return;
    const id = window.setInterval(() => {
      if (Date.now() >= sleepUntil) {
        audioRef.current?.pause();
        setSleep('off');
        setSleepUntil(null);
        setSleepLeftSec(null);
      } else setSleepLeftSec((sleepUntil - Date.now()) / 1000);
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepUntil]);

  // Экран блокировки, наушники, часы.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.metadata = new MediaMetadata({
      title,
      artist,
      artwork: [{ src: artwork, sizes: '512x512', type: 'image/png' }],
    });
    const audio = () => audioRef.current;
    const a = () => actions.current;
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ['play', () => void a().play()],
      ['pause', () => audio()?.pause()],
      ['seekbackward', (d) => a().seek((audio()?.currentTime ?? 0) - (d.seekOffset ?? 15))],
      ['seekforward', (d) => a().seek((audio()?.currentTime ?? 0) + (d.seekOffset ?? 30))],
      ['seekto', (d) => d.seekTime !== undefined && a().seek(d.seekTime)],
      ['nexttrack', next ? () => a().next() : null],
    ];
    for (const [action, handler] of handlers) {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // действие не поддерживается этим браузером
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          // как выше
        }
      }
    };
  }, [title, artist, artwork, next]);

  const total = duration ?? 0;
  const resumeText =
    !started && resumeAt && start === null ? t('resume', { time: clock(resumeAt) }) : null;
  const shown = started ? current : startAt;
  const sleepLeft = sleepLeftSec === null ? null : clock(sleepLeftSec);
  const small =
    'flex min-h-12 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-3 text-ink';

  return (
    <div className="flex flex-col gap-4">
      {/* рядом с PDF на телефоне — полоса внизу: шкала, под ней «Играть», время и перемотка */}
      <div
        data-pin="audio"
        className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-4 in-data-reading:max-lg:grid in-data-reading:max-lg:grid-cols-[auto_1fr] in-data-reading:max-lg:items-center in-data-reading:max-lg:gap-x-2 in-data-reading:max-lg:gap-y-0 in-data-reading:max-lg:rounded-none in-data-reading:max-lg:border-x-0 in-data-reading:max-lg:px-3 in-data-reading:max-lg:pt-1"
      >
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => {
            setPlaying(false);
            if (!audioRef.current?.ended) tracker.onPaused();
          }}
          onTimeUpdate={(e) => {
            const a = e.currentTarget;
            setCurrent(a.currentTime);
            if (started)
              tracker.onTime(a.currentTime, Number.isFinite(a.duration) ? a.duration : null);
            if ('mediaSession' in navigator && Number.isFinite(a.duration) && a.duration > 0) {
              try {
                navigator.mediaSession.setPositionState({
                  duration: a.duration,
                  position: Math.min(a.currentTime, a.duration),
                  playbackRate: a.playbackRate,
                });
              } catch {
                // старые браузеры
              }
            }
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              tracker.onDuration(d);
            }
          }}
          onEnded={() => {
            setPlaying(false);
            tracker.onEnd();
          }}
          onError={() => {
            setPlaying(false);
            setFailed(true);
          }}
        />

        <div className="flex flex-wrap items-center gap-4 in-data-reading:max-lg:order-2 in-data-reading:max-lg:gap-2">
          <button
            ref={playRef}
            type="button"
            onClick={() => (playing ? audioRef.current?.pause() : void play())}
            aria-label={`${playing ? t('pauseAudio') : (resumeText ?? t('listen'))}: ${title}`}
            className="grid size-16 shrink-0 in-data-reading:max-lg:size-12 place-items-center rounded-full bg-accent text-on-accent shadow-lg"
          >
            <Icon name={playing ? 'pause' : 'play'} width="28" height="28" />
          </button>
          <div className="flex flex-col">
            <span className="font-semibold in-data-reading:max-lg:hidden">
              {playing ? t('pauseAudio') : (resumeText ?? t('listen'))}
            </span>
            <span dir="ltr" className="text-sm text-ink-2 tabular-nums">
              {clock(shown)}
              <span className="in-data-reading:max-lg:hidden">
                {' '}
                / {total ? clock(total) : '–:––'}
              </span>
            </span>
          </div>
        </div>

        <label htmlFor={ids.seek} className="sr-only">
          {t('seek')}
        </label>
        <input
          id={ids.seek}
          type="range"
          min={0}
          max={Math.max(1, Math.floor(total))}
          step={1}
          value={Math.floor(shown)}
          onChange={(e) => {
            const to = Number(e.currentTarget.value);
            setCurrent(to);
            if (!started) setResumeAt(null);
            seek(to);
          }}
          aria-valuetext={t('timeOf', { current: clock(shown), total: clock(total) })}
          // шкала времени и перемотка не зеркалятся и в арабском (как в плеерах ОС)
          dir="ltr"
          className="h-11 w-full accent-accent in-data-reading:max-lg:order-1 in-data-reading:max-lg:col-span-2"
        />

        <div className="flex flex-wrap items-center gap-3 in-data-reading:max-lg:order-3 in-data-reading:max-lg:flex-nowrap in-data-reading:max-lg:justify-end in-data-reading:max-lg:gap-1.5">
          <div dir="ltr" className="flex gap-3 in-data-reading:max-lg:gap-1.5">
            <button
              type="button"
              onClick={() => seek((audioRef.current?.currentTime ?? 0) - 15)}
              aria-label={t('back15')}
              className={small}
            >
              <Icon name="back" />
              <span
                aria-hidden="true"
                className="text-sm font-semibold tabular-nums in-data-reading:max-[379px]:hidden"
              >
                15
              </span>
            </button>
            <button
              type="button"
              onClick={() => seek((audioRef.current?.currentTime ?? 0) + 30)}
              aria-label={t('forward30')}
              className={small}
            >
              <Icon name="forward" />
              <span
                aria-hidden="true"
                className="text-sm font-semibold tabular-nums in-data-reading:max-[379px]:hidden"
              >
                30
              </span>
            </button>
          </div>
          <button
            type="button"
            onClick={changeSpeed}
            aria-label={`${t('speedLabel')}: ${speed}×`}
            dir="ltr"
            className="flex min-h-12 min-w-16 items-center justify-center rounded-full border border-line bg-surface px-3 font-semibold tabular-nums"
          >
            {speed}×
          </button>
          <div className="flex max-w-full flex-wrap items-center gap-2 in-data-reading:max-lg:hidden">
            <label htmlFor={ids.sleep} className="flex items-center gap-1 text-ink-2">
              <Icon name="moon" />
              <span>{t('sleep')}</span>
            </label>
            <select
              id={ids.sleep}
              value={sleep}
              onChange={(e) => changeSleep(e.currentTarget.value as Sleep)}
              className="min-h-12 max-w-full min-w-0 rounded-xl border border-field bg-surface px-3 text-ink"
            >
              {SLEEP_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o === 'off'
                    ? t('sleepOff')
                    : o === 'end'
                      ? t('sleepEnd')
                      : t('sleepMinutes', { minutes: Number(o) })}
                </option>
              ))}
            </select>
          </div>
        </div>
        {sleep !== 'off' ? (
          <p className="text-sm text-ink-2 in-data-reading:max-lg:hidden">
            {sleep === 'end' ? t('sleepAtEnd') : t('sleepLeft', { time: sleepLeft ?? '' })}
          </p>
        ) : null}
        {failed ? (
          <p
            role="alert"
            className="text-danger in-data-reading:max-lg:order-4 in-data-reading:max-lg:col-span-2"
          >
            {t('audioError')}
          </p>
        ) : null}
      </div>

      {resumeText ? (
        <button
          type="button"
          onClick={() => {
            setResumeAt(null);
            void play(0);
          }}
          className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('fromStartAudio')}
        </button>
      ) : null}

      {next && countdown.countdown !== null ? (
        <NextUp
          next={next}
          countdown={countdown.countdown}
          audio={next.tab !== 'video'}
          onCancel={() => {
            countdown.cancel();
            playRef.current?.focus();
          }}
        />
      ) : null}

      {children}

      <LessonActions
        slug={slug}
        title={title}
        userId={userId}
        position={() => (started ? (audioRef.current?.currentTime ?? 0) : startAt)}
        initial={initial}
      >
        <a href={`${src}?download=1`} download className={buttonClass}>
          <Icon name="download" />
          {t('download')}
        </a>
      </LessonActions>
    </div>
  );
}
