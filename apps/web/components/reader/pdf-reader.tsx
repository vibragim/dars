'use client';

import { useTranslations } from 'next-intl';
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type Ref,
} from 'react';
import type * as PdfjsModule from 'pdfjs-dist';
import {
  clampZoom,
  createRangeLoader,
  outputScale,
  pageAt,
  parsePageNumber,
  savedPlace,
  savePlace,
  ZOOM,
  type ReadableFile,
} from '@/lib/pdf-reader';
import { Icon } from '../icons';

type Pdfjs = typeof PdfjsModule;
type Book = {
  pdfjs: Pdfjs;
  pdf: PdfjsModule.PDFDocumentProxy;
  pages: number;
  ratio: number;
  width: number;
};

/** Шире этого страницу «по ширине окна» не растягиваем: строки стали бы слишком крупными. */
const FIT_MAX = 1000;
/** После изменения масштаба ждём, пока жест закончится, и рисуем заново чётко. */
const SHARPEN_MS = 200;
const SAVE_MS = 400;

const TOOL =
  'grid size-11 shrink-0 place-items-center rounded-xl text-ink hover:bg-surface-2 aria-disabled:text-ink-2 aria-disabled:opacity-50';

async function openBook(
  file: ReadableFile,
  loader: ReturnType<typeof createRangeLoader>,
  connect: (deliver: (begin: number, chunk: Uint8Array) => void) => void,
) {
  // сборка legacy — для телефонов с браузером не последней версии
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as Pdfjs;
  const base = `/pdfjs/${pdfjs.version}/`;
  pdfjs.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;
  // Размер файла знаем из базы: Next.js убирает Content-Length из ответа, и сама
  // pdf.js скачивала бы книгу целиком, не дойдя до кусков.
  class Transport extends pdfjs.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      void loader.request(begin, end);
    }
    override abort() {
      loader.abort();
    }
  }
  const transport = new Transport(file.sizeBytes, null);
  connect((begin, chunk) => transport.onDataRange(begin, chunk));
  return {
    pdfjs,
    task: pdfjs.getDocument({
      range: transport,
      rangeChunkSize: 256 * 1024,
      disableAutoFetch: true, // только нужные страницы: на телефоне это трафик слушателя
      disableStream: true,
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}standard_fonts/`,
      wasmUrl: `${base}wasm/`,
      iccUrl: `${base}iccs/`,
    }),
  };
}

/**
 * PDF внутри урока (ADR 0028): страницы одна под другой, рисуются только
 * ближние. Масштаб — кнопками, двумя пальцами и Ctrl+колесо; место чтения
 * запоминается на устройстве.
 */
export function PdfReader({
  file,
  files,
  onClose,
  onSwitch,
}: {
  file: ReadableFile;
  files: readonly ReadableFile[];
  onClose: () => void;
  onSwitch: (id: string) => void;
}) {
  const t = useTranslations('lectures.reader');
  const [book, setBook] = useState<Book | null>(null);
  const [failed, setFailed] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const closeRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<() => void>(() => {});
  const view = useRef<PagesHandle | null>(null);

  useEffect(() => closeRef.current?.focus(), []);

  useEffect(() => {
    let gone = false;
    let destroy: (() => void) | null = null;
    let deliver: (begin: number, chunk: Uint8Array) => void = () => {};
    const loader = createRangeLoader({
      href: file.href,
      deliver: (begin, chunk) => deliver(begin, chunk),
      onStall: (value) => {
        if (!gone) setStalled(value);
      },
    });
    retryRef.current = loader.retry;
    (async () => {
      const { pdfjs, task } = await openBook(file, loader, (fn) => {
        deliver = fn;
      });
      destroy = () => void task.destroy();
      if (gone) return destroy();
      const pdf = await task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (gone) return;
      setBook({
        pdfjs,
        pdf,
        pages: pdf.numPages,
        ratio: first.width / first.height,
        width: first.width / first.userUnit,
      });
    })().catch((error: unknown) => {
      if (gone) return;
      console.warn('pdf-reader: файл не открылся', error);
      setFailed(true);
    });
    return () => {
      gone = true;
      loader.abort();
      destroy?.();
    };
  }, [file]);

  const change = (factor: number) => view.current?.zoomTo(zoom * factor);

  return (
    <section
      data-reader=""
      aria-label={t('label', { title: file.title })}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) onClose();
      }}
      className="flex min-h-0 flex-col overflow-hidden bg-surface-2 lg:rounded-2xl lg:border lg:border-line"
    >
      <div className="flex items-center gap-1 border-b border-line bg-surface px-1">
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className={TOOL}
        >
          <Icon name="close" />
        </button>
        {files.length > 1 ? (
          <select
            aria-label={t('choose')}
            value={file.id}
            onChange={(event) => onSwitch(event.currentTarget.value)}
            className="min-h-11 min-w-0 flex-1 truncate rounded-xl bg-surface px-1 font-semibold text-ink"
          >
            {files.map((f) => (
              <option key={f.id} value={f.id}>
                {f.title}
              </option>
            ))}
          </select>
        ) : (
          <h2 className="min-w-0 flex-1 truncate font-semibold">
            <bdi>{file.title}</bdi>
          </h2>
        )}
        <button
          type="button"
          onClick={() => change(1 / ZOOM.step)}
          aria-disabled={!book || zoom <= ZOOM.min || undefined}
          aria-label={t('zoomOut')}
          className={TOOL}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          onClick={() => change(ZOOM.step)}
          aria-disabled={!book || zoom >= ZOOM.max || undefined}
          aria-label={t('zoomIn')}
          className={TOOL}
        >
          <Icon name="plus" />
        </button>
        <a
          href={file.href}
          target="_blank"
          rel="noopener"
          aria-label={t('newTab')}
          className={TOOL}
        >
          <Icon name="external" />
        </a>
      </div>
      {stalled ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 bg-surface px-3 py-2">
          <p className="flex-1">{t('offline')}</p>
          <button
            type="button"
            onClick={() => retryRef.current()}
            className="min-h-11 rounded-xl border border-line px-3 font-semibold text-accent"
          >
            {t('retry')}
          </button>
        </div>
      ) : null}
      {failed ? (
        <div role="alert" className="m-auto flex flex-col items-center gap-3 p-6 text-center">
          <p>{t('failed')}</p>
          <a
            href={file.href}
            target="_blank"
            rel="noopener"
            className="inline-flex min-h-12 items-center rounded-2xl bg-accent px-5 font-semibold text-on-accent"
          >
            {t('newTab')}
          </a>
        </div>
      ) : book ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Pages
            book={book}
            id={file.id}
            zoom={zoom}
            onZoom={setZoom}
            onPage={setPage}
            ref={view}
          />
          <PageField
            page={page}
            pages={book.pages}
            onGo={(n) => view.current?.goTo({ page: n, part: 0 })}
          />
        </div>
      ) : (
        <p role="status" className="m-auto p-6 text-ink-2">
          {stalled ? '' : t('loading')}
        </p>
      )}
    </section>
  );
}

/** «12 / 340» поверх страниц: сколько прочитано; число можно ввести, чтобы перейти. */
function PageField({
  page,
  pages,
  onGo,
}: {
  page: number;
  pages: number;
  onGo: (page: number) => void;
}) {
  const t = useTranslations('lectures.reader');
  const [draft, setDraft] = useState<string | null>(null);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const target = draft === null ? null : parsePageNumber(draft, pages);
    setDraft(null);
    if (target !== null && target !== page) onGo(target);
  }

  return (
    <form
      onSubmit={submit}
      dir="ltr"
      className="absolute inset-x-0 bottom-3 mx-auto flex w-fit items-center gap-1 rounded-full border border-line bg-surface px-3 text-sm tabular-nums shadow-lg"
    >
      <input
        aria-label={t('page', { pages })}
        value={draft ?? String(page)}
        inputMode="numeric"
        enterKeyHint="go"
        autoComplete="off"
        style={{ width: `${String(pages).length + 0.5}ch` }}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => submit()}
        className="min-h-11 bg-transparent text-end text-base font-semibold text-ink"
      />
      <span aria-hidden="true" className="text-ink-2">
        / {pages}
      </span>
    </form>
  );
}

type PagesHandle = {
  goTo: (place: { page: number; part: number }) => void;
  zoomTo: (zoom: number) => void;
};

/** Точка, которая при смене масштаба или ширины окна остаётся на месте. */
type Anchor = { page: number; partX: number; partY: number; x: number; y: number };

function Pages({
  book,
  id,
  zoom,
  onZoom,
  onPage,
  ref,
}: {
  book: Book;
  id: string;
  zoom: number;
  onZoom: (zoom: number) => void;
  onPage: (page: number) => void;
  ref: Ref<PagesHandle>;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  const [near, setNear] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef<Anchor | null>(null);
  const zoomRef = useRef(zoom);
  const width = fit * zoom;
  const sharp = useSettled(width, SHARPEN_MS);

  const pageEls = () => list.current!.children as HTMLCollectionOf<HTMLElement>;

  /** Что сейчас под точкой окна (x, y). */
  const take = useCallback((x: number, y: number): Anchor => {
    const box = scroller.current!;
    const els = pageEls();
    const tops = Array.from(els, (el) => el.offsetTop);
    const page = pageAt(tops, box.scrollTop + y);
    const el = els[page - 1]!;
    return {
      page,
      partX: (box.scrollLeft + x - el.offsetLeft) / el.offsetWidth,
      partY: (box.scrollTop + y - el.offsetTop) / el.offsetHeight,
      x,
      y,
    };
  }, []);

  const restore = useCallback((a: Anchor) => {
    const box = scroller.current!;
    const el = pageEls()[a.page - 1];
    if (!el) return;
    box.scrollTop = el.offsetTop + a.partY * el.offsetHeight - a.y;
    box.scrollLeft = el.offsetLeft + a.partX * el.offsetWidth - a.x;
  }, []);

  const goTo = useCallback(
    ({ page, part }: { page: number; part: number }) =>
      restore({ page, partX: 0, partY: part, x: 0, y: 0 }),
    [restore],
  );

  const zoomTo = useCallback(
    (next: number, at?: { x: number; y: number }) => {
      const value = clampZoom(next);
      if (value === zoomRef.current) return;
      const box = scroller.current!;
      anchor.current = take(at?.x ?? box.clientWidth / 2, at?.y ?? box.clientHeight / 3);
      zoomRef.current = value;
      onZoom(value);
    },
    [onZoom, take],
  );

  useImperativeHandle(ref, () => ({ goTo, zoomTo }), [goTo, zoomTo]);

  // ширина окна: поворот телефона, открытие клавиатуры, изменение размера
  useLayoutEffect(() => {
    const box = scroller.current!;
    const measure = () => {
      const next = Math.min(FIT_MAX, box.clientWidth - 16);
      setFit((was) => {
        if (was > 0 && next !== was) anchor.current ??= take(0, 0);
        return next > 0 ? next : was;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [take]);

  // первый показ — с места, где остановились; дальше — держим точку под пальцами
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (width <= 0) return;
    if (!placed.current) {
      placed.current = true;
      const place = savedPlace(id);
      if (place && place.page <= book.pages) goTo(place);
    } else if (anchor.current) restore(anchor.current);
    anchor.current = null;
  }, [width, id, book.pages, goTo, restore]);

  // ближние страницы: видимые и по экрану сверху и снизу
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) =>
        setNear((was) => {
          const next = new Set(was);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
            else next.delete(n);
          }
          return next;
        }),
      { root: scroller.current, rootMargin: '75% 0px' },
    );
    for (const el of pageEls()) observer.observe(el);
    return () => observer.disconnect();
  }, [book]);

  // номер страницы и место чтения
  useEffect(() => {
    const box = scroller.current!;
    let frame = 0;
    let timer = 0;
    const save = () => {
      const { page, partY } = take(0, 0);
      savePlace(id, { page, part: partY });
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => onPage(take(0, box.clientHeight / 3).page));
      window.clearTimeout(timer);
      timer = window.setTimeout(save, SAVE_MS);
    };
    onScroll();
    box.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', save);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      box.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', save);
    };
  }, [id, onPage, take]);

  // два пальца и Ctrl+колесо меняют масштаб страниц, а не всего сайта с плеером
  useEffect(() => {
    const box = scroller.current!;
    const point = (x: number, y: number) => {
      const r = box.getBoundingClientRect();
      return { x: x - r.left, y: y - r.top };
    };
    let pinch: { distance: number; zoom: number } | null = null;
    const spread = (e: TouchEvent) =>
      Math.hypot(
        e.touches[0]!.clientX - e.touches[1]!.clientX,
        e.touches[0]!.clientY - e.touches[1]!.clientY,
      );
    const onStart = (e: TouchEvent) => {
      pinch = e.touches.length === 2 ? { distance: spread(e), zoom: zoomRef.current } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      zoomTo(
        (pinch.zoom * spread(e)) / Math.max(1, pinch.distance),
        point(
          (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2,
          (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2,
        ),
      );
    };
    const onEnd = () => {
      pinch = null;
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomTo(zoomRef.current * Math.exp(-e.deltaY / 300), point(e.clientX, e.clientY));
    };
    box.addEventListener('touchstart', onStart, { passive: true });
    box.addEventListener('touchmove', onMove, { passive: false });
    box.addEventListener('touchend', onEnd);
    box.addEventListener('touchcancel', onEnd);
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      box.removeEventListener('touchstart', onStart);
      box.removeEventListener('touchmove', onMove);
      box.removeEventListener('touchend', onEnd);
      box.removeEventListener('touchcancel', onEnd);
      box.removeEventListener('wheel', onWheel);
    };
  }, [zoomTo]);

  return (
    <div
      ref={scroller}
      // с клавиатуры листают стрелками, PageDown и пробелом
      tabIndex={0}
      role="group"
      dir="ltr"
      className="relative min-h-0 flex-1 touch-pan-x touch-pan-y overflow-auto overscroll-contain [scrollbar-gutter:stable] focus-visible:-outline-offset-3"
    >
      <div
        ref={list}
        style={{ '--page-w': width } as CSSProperties}
        className="flex w-max min-w-full flex-col items-center gap-2 p-2 pb-20"
      >
        {Array.from({ length: book.pages }, (_, i) => (
          <PdfPage key={i} book={book} n={i + 1} width={near.has(i + 1) ? sharp : 0} />
        ))}
      </div>
    </div>
  );
}

/** Значение, которое не менялось ms миллисекунд; самое первое — сразу. */
function useSettled(value: number, ms: number): number {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), settled > 0 ? ms : 0);
    return () => window.clearTimeout(timer);
  }, [value, ms, settled]);
  return settled;
}

/** Одна страница: рамка нужного размера всегда, рисунок и текст — только у ближних. */
const PdfPage = memo(function PdfPage({
  book,
  n,
  width,
}: {
  book: Book;
  n: number;
  /** Ширина, для которой рисовать; 0 — страница далеко, память освобождаем. */
  width: number;
}) {
  const t = useTranslations('lectures.reader');
  const holder = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ ratio: book.ratio, width: book.width });
  const [broken, setBroken] = useState(false);
  const shown = width > 0;

  useEffect(() => {
    if (width <= 0) return;
    let gone = false;
    let cancel: (() => void) | null = null;
    (async () => {
      const page = await book.pdf.getPage(n);
      if (gone) return;
      const base = page.getViewport({ scale: 1 });
      setSize({ ratio: base.width / base.height, width: base.width / page.userUnit });
      const scale = width / base.width;
      const k = outputScale(width, base.height * scale, window.devicePixelRatio);
      const viewport = page.getViewport({ scale: scale * k });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.className = 'absolute inset-0 size-full';
      const task = page.render({ canvas, viewport });
      cancel = () => task.cancel();
      await task.promise;
      cancel = null;
      if (gone) return free(canvas);
      // прежний рисунок (другого масштаба) виден до последнего: страница не мигает
      const old = [...holder.current!.querySelectorAll('canvas')];
      holder.current!.replaceChildren(canvas);
      old.forEach(free);
      setBroken(false);
    })().catch((error: unknown) => {
      if (gone || (error as Error)?.name === 'RenderingCancelledException') return;
      console.warn(`pdf-reader: страница ${n}`, error);
      setBroken(true);
    });
    return () => {
      gone = true;
      cancel?.();
    };
  }, [book, n, width]);

  // текст поверх рисунка: его выделяют, копируют и читает экранный диктор
  useEffect(() => {
    if (!shown) return;
    const container = text.current!;
    const canvases = holder.current!;
    let layer: InstanceType<Pdfjs['TextLayer']> | null = null;
    let page: PdfjsModule.PDFPageProxy | null = null;
    let gone = false;
    (async () => {
      page = await book.pdf.getPage(n);
      if (gone) return;
      layer = new book.pdfjs.TextLayer({
        textContentSource: page.streamTextContent({ includeMarkedContent: true }),
        container,
        viewport: page.getViewport({ scale: 1 }),
      });
      await layer.render();
    })().catch(() => {}); // без текста страница всё равно видна
    return () => {
      gone = true;
      layer?.cancel();
      container.replaceChildren();
      canvases.querySelectorAll('canvas').forEach(free);
      canvases.replaceChildren();
      page?.cleanup();
    };
  }, [book, n, shown]);

  return (
    <div
      data-page={n}
      role="group"
      aria-label={t('pageLabel', { page: n })}
      style={
        {
          width: 'calc(var(--page-w) * 1px)',
          aspectRatio: String(size.ratio),
          '--page-pt': size.width,
        } as CSSProperties
      }
      className="relative shrink-0 bg-white shadow-sm"
    >
      <div ref={holder} aria-hidden="true" className="absolute inset-0" />
      <div ref={text} className="pdf-text" />
      {broken ? (
        <p className="absolute inset-0 grid place-items-center p-6 text-center text-black">
          {t('pageFailed')}
        </p>
      ) : null}
    </div>
  );
});

/** Safari держит память холста, пока его размер не обнулить. */
function free(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}
