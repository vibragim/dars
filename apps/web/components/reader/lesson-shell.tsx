'use client';

import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import type { ReadableFile } from '@/lib/pdf-reader';
import { editLessonUrl } from '@/lib/lesson-tab';

/** Открытый в уроке файл — в адресе: «Назад» закрывает чтение, «Обновить» не теряет его. */
const PARAM = 'read';

// программа чтения нужна не всем: её код загружается, только когда файл открывают
const PdfReader = dynamic(() => import('./pdf-reader').then((m) => m.PdfReader), {
  ssr: false,
  loading: () => <ReaderFrame />,
});

/** Пустая панель, пока загружается сама программа чтения: экран не прыгает. */
function ReaderFrame() {
  const t = useTranslations('lectures.reader');
  return (
    <div data-reader="" className="grid place-items-center bg-surface-2 text-ink-2">
      <p role="status">{t('loading')}</p>
    </div>
  );
}

const Reading = createContext<{
  current: string | null;
  open: (id: string) => void;
  ids: ReadonlySet<string>;
} | null>(null);

/**
 * Страница урока, где PDF читают рядом с плеером (ADR 0028). На компьютере
 * файл встаёт справа, на телефоне — под плеером. Плеер при этом остаётся тем
 * же элементом страницы, меняются только стили: звук и видео не прерываются.
 */
export function LessonShell({
  files,
  aside,
  children,
}: {
  files: readonly ReadableFile[];
  /** Список серии справа от плеера; пока читают, он спрятан. */
  aside: ReactNode;
  children: ReactNode;
}) {
  const query = useSearchParams();
  const values = query.getAll(PARAM);
  const file = (values.length === 1 && files.find((f) => f.id === values[0])) || null;
  const current = file?.id ?? null;
  /** Чтение открыли на этой странице: закрыть — шаг назад, а не ещё одна запись в истории. */
  const pushed = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const column = useRef<HTMLDivElement>(null);

  const value = useMemo(
    () => ({
      current,
      ids: new Set(files.map((f) => f.id)),
      open(id: string) {
        opener.current = document.activeElement as HTMLElement | null;
        const url = new URL(window.location.href);
        url.searchParams.set(PARAM, id);
        pushed.current = true;
        window.history.pushState(null, '', url);
      },
    }),
    [current, files],
  );

  function close() {
    if (pushed.current) window.history.back();
    else editLessonUrl((params) => params.delete(PARAM));
  }

  useReturnFocus(current, opener, column);
  useEffect(() => {
    if (current === null) pushed.current = false;
  }, [current]);

  return (
    <Reading.Provider value={value}>
      <article
        data-wide={aside && !file ? '' : undefined}
        data-reading={file ? '' : undefined}
        className={`flex flex-col gap-5 ${
          file
            ? 'lg:grid lg:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)] lg:items-start lg:gap-6'
            : aside
              ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start lg:gap-8'
              : ''
        }`}
      >
        <div
          ref={column}
          className={`flex min-w-0 flex-col gap-5 ${
            // своя прокрутка: до опроса и теста можно долистать, не теряя страницу книги;
            // поля — чтобы прокрутка не обрезала рамку фокуса
            file
              ? 'lg:sticky lg:top-20 lg:-m-1.5 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:overscroll-contain lg:p-1.5'
              : ''
          }`}
        >
          {children}
        </div>
        {file ? (
          <PdfReader
            key={file.id}
            file={file}
            files={files}
            onClose={close}
            onSwitch={(id) => editLessonUrl((params) => params.set(PARAM, id))}
          />
        ) : null}
        {aside ? <div className={file ? 'hidden' : 'contents'}>{aside}</div> : null}
      </article>
    </Reading.Provider>
  );
}

/** Закрыли чтение — фокус возвращается на кнопку, которой его открыли. */
function useReturnFocus(
  current: string | null,
  opener: RefObject<HTMLElement | null>,
  column: RefObject<HTMLElement | null>,
) {
  const before = useRef(current);
  useEffect(() => {
    const was = before.current;
    before.current = current;
    if (was === null || current !== null) return;
    const button =
      opener.current ?? column.current?.querySelector<HTMLElement>(`[data-read="${was}"]`);
    button?.focus();
  }, [current, opener, column]);
}

/**
 * «Читать здесь». Это ссылка на сам файл: без скриптов и по Ctrl+щелчку он
 * откроется в новой вкладке, как обычно.
 */
export function ReadLink({
  id,
  href,
  className,
  children,
}: {
  id: string;
  href: string;
  className: string;
  children: ReactNode;
}) {
  const reading = useContext(Reading);
  const here = reading?.ids.has(id) ?? false;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      data-read={id}
      aria-current={reading?.current === id ? 'true' : undefined}
      onClick={(event) => {
        if (!here || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        if (reading?.current !== id) reading?.open(id);
      }}
      className={className}
    >
      {children}
    </a>
  );
}
