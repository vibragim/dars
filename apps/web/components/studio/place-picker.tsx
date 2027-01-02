'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useState } from 'react';

export type PickedPlace = {
  kind: 'lesson' | 'playlist';
  id: string;
  title: string;
  /** Урок или плейлист в корзине: место сохраняется, но слушатели его не видят. */
  trashed?: boolean;
};
type Found = PickedPlace & { published: boolean };

/** Сколько ждать после последней буквы, прежде чем искать. */
const DELAY_MS = 300;

/**
 * Где ещё показать опрос или тест, кроме «Новостей»: урок или плейлист. Поиск
 * по словам названия; черновик урока можно выбрать — слушатель увидит опрос
 * там, когда урок опубликуют.
 */
export function PlacePicker({
  value,
  onChange,
  attach,
  onAttach,
  focusId,
  error,
}: {
  value: PickedPlace | null;
  onChange: (place: PickedPlace | null) => void;
  /** Выбрано «ещё у урока или плейлиста» (место может быть ещё не найдено). */
  attach: boolean;
  onAttach: (attach: boolean) => void;
  /** id поля, куда мастер переводит фокус при ошибке. */
  focusId: string;
  error?: string | null;
}) {
  const t = useTranslations('cabinet.place');
  const id = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/studio/places?q=${encodeURIComponent(q)}`, {
        credentials: 'same-origin',
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data: { places?: Found[] }) => {
          setFailed(false);
          setFound(data.places ?? []);
        })
        .catch(() => {
          if (!controller.signal.aborted) setFailed(true);
        });
    }, DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const list = query.trim().length >= 2 ? found : null;

  return (
    <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-hint`}>
      <legend className="font-semibold">{t('legend')}</legend>
      <p id={`${id}-hint`} className="text-sm text-ink-2">
        {t('hint')}
      </p>
      <label className="flex min-h-12 items-center gap-3">
        <input
          type="radio"
          name={`${id}-attach`}
          checked={!attach}
          onChange={() => {
            onAttach(false);
            onChange(null);
          }}
          className="size-5 accent-accent"
        />
        {t('newsOnly')}
      </label>
      <label className="flex min-h-12 items-center gap-3">
        <input
          type="radio"
          name={`${id}-attach`}
          checked={attach}
          onChange={() => onAttach(true)}
          className="size-5 accent-accent"
        />
        {t('alsoPlace')}
      </label>

      {attach ? (
        <div className="flex flex-col gap-3 ps-8">
          {value ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-accent p-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-ink-2">
                  {t(value.kind)}
                  {value.trashed ? ` · ${t('trashed')}` : ''}
                </span>
                <bdi className="font-semibold wrap-anywhere">{value.title}</bdi>
              </span>
              <button
                id={focusId}
                type="button"
                onClick={() => {
                  onChange(null);
                  requestAnimationFrame(() => document.getElementById(focusId)?.focus());
                }}
                aria-describedby={error ? `${id}-error` : undefined}
                className="min-h-11 px-3 text-accent underline underline-offset-4"
              >
                {t('change')}
              </button>
            </div>
          ) : (
            <>
              <label htmlFor={focusId} className="text-sm font-semibold">
                {t('search')}
              </label>
              <input
                id={focusId}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-describedby={error ? `${id}-error` : undefined}
                aria-invalid={error ? true : undefined}
                autoComplete="off"
                className="min-h-12 rounded-xl border border-field bg-surface px-4 text-ink"
              />
              <p aria-live="polite" className="text-sm text-ink-2">
                {failed
                  ? t('failed')
                  : list === null
                    ? t('typeMore')
                    : list.length === 0
                      ? t('nothing')
                      : t('found', { count: list.length })}
              </p>
              {list && list.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {list.map((p) => (
                    <li key={`${p.kind}:${p.id}`}>
                      <button
                        type="button"
                        onClick={() => {
                          onChange({ kind: p.kind, id: p.id, title: p.title });
                          // список пропал вместе с нажатой кнопкой: фокус — на выбранное
                          requestAnimationFrame(() => document.getElementById(focusId)?.focus());
                        }}
                        className="flex min-h-12 w-full flex-col items-start rounded-xl border border-line px-4 py-2 text-start hover:border-accent"
                      >
                        <span className="text-sm text-ink-2">
                          {t(p.kind)}
                          {p.published ? '' : ` · ${t('draft')}`}
                        </span>
                        <bdi className="wrap-anywhere">{p.title}</bdi>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
