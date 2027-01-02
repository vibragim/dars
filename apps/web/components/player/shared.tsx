'use client';

import Link from 'next/link';
import { loginHref } from '@/lib/return-to';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { countListen } from '@/lib/count-listen';
import type { LessonTab } from '@/lib/lesson-tab';
import { flush, pickResume, readOne, record, type SavedPlace } from '@/lib/progress-store';
import { postJson } from '../auth/api';
import { Icon } from '../icons';
import { DoneButton } from './done-button';
import { useFocusAfter } from '../use-focus-after';

/** Общее для встроенного видеоплеера и своего аудиоплеера. */

export type Next = {
  slug: string;
  title: string;
  listSlug: string | null;
  /** Вкладка урока, на которой открыть следующую серию (ADR 0016). */
  tab?: LessonTab;
};
export type Initial = SavedPlace | null;

/**
 * Человек уже переключал вкладки «Видео»/«Аудио» на этой странице (ADR 0016).
 * Тогда ?t= из ссылки больше не действует: плеер, показанный снова, продолжает
 * с места, где остановились, а не перескакивает к моменту из ссылки.
 */
export const TabSwitched = createContext(false);

/**
 * ?t= из ссылки — до первого переключения вкладки; null — с сохранённого места.
 * Адрес смотрим живой: после переключения ?t= из него уходит, а «Назад» показывает
 * страницу с прежними данными сервера, где момент из ссылки ещё есть.
 */
export function useLinkStart(start: number | null): number | null {
  const switched = useContext(TabSwitched);
  const linked = useSearchParams().has('t');
  return switched || !linked ? null : start;
}

export const SAVE_EVERY_SEC = 5;
export const NEXT_DELAY_SEC = 5;
/** Урок считается начатым после 10 секунд звучания. */
const START_AFTER_SEC = 10;
export const buttonClass =
  'flex min-h-12 max-w-full items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-2 text-start font-semibold';

export const nextHref = (next: Next) =>
  `/l/${next.slug}?${new URLSearchParams({
    ...(next.listSlug ? { list: next.listSlug } : {}),
    ...(next.tab ? { tab: next.tab } : {}),
    autoplay: '1',
  })}`;

/**
 * Где продолжить: ссылка с ?t= важнее сохранённой позиции; из сервера и
 * устройства — более позднее (pickResume); досмотренное — с начала.
 */
export function useResume(
  slug: string,
  start: number | null,
  initial: Initial,
  userId: string | null,
) {
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  useEffect(() => {
    if (start !== null) return;
    const at = pickResume(initial, readOne(slug, userId));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- позиция с устройства видна только в браузере
    if (at !== null) setResumeAt(at);
  }, [slug, start, initial, userId]);
  return [resumeAt, setResumeAt] as const;
}

/**
 * Запись позиции: каждые 5 с, при паузе, в конце (досмотрено) и при уходе со
 * страницы. onEnded срабатывает один раз, даже если плеер сообщил о конце дважды.
 */
export function useProgressTracker(slug: string, userId: string | null, onEnded: () => void) {
  const time = useRef({ current: 0, duration: null as number | null, lastSaved: -SAVE_EVERY_SEC });
  const endedRef = useRef(false);
  const onEndedRef = useRef(onEnded);
  /** Сколько секунд прозвучало подряд: перемотка и случайное нажатие — ещё не «начали». */
  const heard = useRef({ sec: 0, last: null as number | null, counted: false });
  useEffect(() => {
    onEndedRef.current = onEnded;
  });

  const onTime = useCallback(
    (current: number, duration?: number | null) => {
      const s = time.current;
      const h = heard.current;
      const step = h.last === null ? 0 : current - h.last;
      if (step > 0 && step < 3) h.sec += step;
      h.last = current;
      if (!h.counted && h.sec >= START_AFTER_SEC) {
        h.counted = true;
        countListen(slug, 'start');
      }
      s.current = current;
      if (duration) s.duration = duration;
      if (s.duration && current < s.duration - 5) endedRef.current = false; // перемотали назад после конца
      if (Math.abs(current - s.lastSaved) >= SAVE_EVERY_SEC) {
        s.lastSaved = current;
        record(slug, current, s.duration, { owner: userId });
      }
    },
    [slug, userId],
  );
  const onDuration = useCallback((duration: number) => {
    time.current.duration = duration;
  }, []);
  const onPaused = useCallback(() => {
    const s = time.current;
    record(slug, s.current, s.duration, { owner: userId });
    flush();
  }, [slug, userId]);
  const onEnd = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    const s = time.current;
    record(slug, s.duration ?? s.current, s.duration, { owner: userId, completed: true });
    // перемотали сразу в конец — не дослушали
    if (heard.current.counted) countListen(slug, 'finish');
    flush();
    onEndedRef.current();
  }, [slug, userId]);
  /** Отметка «открывал» (для «Новое для вас»), не затирая сохранённое место. */
  const markOpened = useCallback(
    (at: number) => {
      if (!readOne(slug, userId)) record(slug, at, null, { owner: userId });
    },
    [slug, userId],
  );

  useEffect(() => {
    const onHide = () => {
      if (time.current.current > 0) {
        record(slug, time.current.current, time.current.duration, { owner: userId });
      }
      flush();
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      onHide();
      window.removeEventListener('pagehide', onHide);
    };
  }, [slug, userId]);

  return { time, onTime, onDuration, onPaused, onEnd, markOpened };
}

/** «Следующая серия через 5 с» с отменой; по истечении — переход с автозапуском. */
export function useNextCountdown(next: Next | null) {
  const router = useRouter();
  const [countdown, setCountdown] = useState<number | null>(null);
  useEffect(() => {
    if (countdown === null || !next) return;
    if (countdown <= 0) {
      router.push(nextHref(next));
      return;
    }
    const timer = window.setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown, next, router]);
  return {
    countdown,
    start: useCallback(() => {
      // читают PDF рядом с плеером: урок кончился, а страницу книги из-под глаз не убираем
      if (next && !document.querySelector('[data-reading]')) setCountdown(NEXT_DELAY_SEC);
    }, [next]),
    cancel: useCallback(() => setCountdown(null), []),
  };
}

export function NextUp({
  next,
  countdown,
  audio = false,
  onCancel,
}: {
  next: Next;
  countdown: number;
  /** Следующую серию будут слушать, а не смотреть. */
  audio?: boolean;
  onCancel: () => void;
}) {
  const t = useTranslations('lectures');
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Фокус на «Отмена», когда появился отсчёт: успеть остановить с клавиатуры.
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-accent bg-surface p-4">
      {/* Озвучивается один раз; меняющиеся секунды скрыты от экранного диктора. */}
      <p role="status" className="sr-only">
        {t('nextUp', { title: next.title, seconds: NEXT_DELAY_SEC })}
      </p>
      <p aria-hidden="true" className="font-semibold">
        {t('nextIn', { seconds: Math.max(countdown, 0) })}
      </p>
      <p aria-hidden="true">{next.title}</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href={nextHref(next)}
          className="flex min-h-12 items-center rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
        >
          {t(audio ? 'nextNowAudio' : 'nextNow')}
        </Link>
        <button ref={cancelRef} type="button" onClick={onCancel} className={buttonClass}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}

/** «Поделиться с этого места», «Сохранить момент» и «Отметить просмотренным». */
export function LessonActions({
  slug,
  title,
  userId,
  position,
  momentsAvailable = true,
  initial,
  children,
}: {
  slug: string;
  title: string;
  userId: string | null;
  /** Текущая секунда (или откуда начнётся воспроизведение). */
  position: () => number;
  /** false — плеер не сообщает время (VK), момент сохранить нельзя. */
  momentsAvailable?: boolean;
  initial: Initial;
  children?: React.ReactNode;
}) {
  const t = useTranslations('lectures');
  const router = useRouter();
  const [moment, setMoment] = useState<'idle' | 'busy' | 'saved' | 'error' | 'signedOut'>('idle');
  // вход закончился, пока слушали: на месте кнопки — ссылка «Войдите», фокус на неё
  const loginRef = useFocusAfter<HTMLAnchorElement>(moment === 'signedOut');
  const [shareNote, setShareNote] = useState(false);

  async function saveMoment() {
    if (moment === 'busy' || moment === 'saved') return; // второе нажатие подряд
    setMoment('busy');
    const result = await postJson('/api/bookmarks', { slug, positionSec: Math.floor(position()) });
    if (!result.ok && result.status === 401) return setMoment('signedOut');
    setMoment(result.ok ? 'saved' : 'error');
    // список «Моменты» по кнопке «Назад» покажет и этот
    if (result.ok) router.refresh();
    window.setTimeout(() => setMoment('idle'), 3000);
  }

  async function shareFromHere() {
    const sec = Math.floor(position());
    const url = new URL(`/l/${slug}`, window.location.origin);
    if (sec > 0) url.searchParams.set('t', String(sec));
    if (navigator.share) {
      await navigator.share({ title, url: url.toString() }).catch(() => {});
      return;
    }
    const ok = await navigator.clipboard
      ?.writeText(url.toString())
      .then(() => true)
      .catch(() => false);
    if (!ok) window.prompt(t('copyPrompt'), url.toString());
    else {
      setShareNote(true);
      window.setTimeout(() => setShareNote(false), 2500);
    }
  }

  return (
    <div className="flex flex-wrap gap-3">
      <button type="button" onClick={shareFromHere} className={buttonClass}>
        <Icon name="share" />
        <span aria-live="polite">{shareNote ? t('copied') : t('shareFromHere')}</span>
      </button>
      {!momentsAvailable ? null : userId && moment !== 'signedOut' ? (
        <button type="button" onClick={saveMoment} className={buttonClass}>
          <Icon name="bookmark" />
          <span aria-live="polite">
            {moment === 'saved'
              ? t('momentSaved')
              : moment === 'error'
                ? t('momentError')
                : t('saveMoment')}
          </span>
        </button>
      ) : (
        <Link
          ref={loginRef}
          href={loginHref(`/l/${slug}`)}
          // место в уроке берём в момент нажатия: вернёмся на ту же минуту
          onClick={(event) => {
            const sec = Math.floor(position());
            if (sec <= 0 || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            router.push(loginHref(`/l/${slug}?t=${sec}`));
          }}
          className={buttonClass}
        >
          <Icon name="bookmark" />
          {t('saveMomentLogin')}
        </Link>
      )}
      <DoneButton slug={slug} userId={userId} initial={initial} />
      {children}
    </div>
  );
}
