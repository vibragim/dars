'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { lessonQueryString, type LessonQuery } from '@/lib/lesson-filter';

const PAUSE_MS = 350;

/**
 * Поиск и плейлист в «Материалах»: список меняется по мере ввода. Без скриптов
 * это обычная форма, которую отправляет Enter.
 */
export function LessonFilters({
  query,
  playlists,
}: {
  query: LessonQuery;
  playlists: Array<{ id: string; title: string }>;
}) {
  const t = useTranslations('studio');
  const router = useRouter();
  const [text, setText] = useState(query.q ?? '');
  const timer = useRef<number | undefined>(undefined);
  /** Что уже открыто или открывается: тот же запрос второй раз не шлём. */
  const sent = useRef(query.q ?? '');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // запрос сменился не отсюда («Все уроки», «назад»); пока человек печатает, поле не трогаем
  useEffect(() => {
    if (document.activeElement === field.current) return;
    sent.current = query.q ?? '';
    setText(query.q ?? '');
  }, [query.q]);

  function open(over: Partial<LessonQuery>) {
    window.clearTimeout(timer.current);
    const q = ('q' in over ? over.q : text)?.trim() ?? '';
    sent.current = q;
    const list = lessonQueryString({ ...query, ...over, q, page: 1 });
    // replace: «назад» ведёт со списка на прошлую страницу, а не по буквам запроса
    router.replace(`/studio/materials${list ? `?${list}` : ''}`, { scroll: false });
  }

  return (
    <form
      action="/studio/materials"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        open({});
      }}
      className="flex flex-col gap-3 sm:flex-row"
    >
      {query.status ? <input type="hidden" name="status" value={query.status} /> : null}
      <input
        ref={field}
        name="q"
        type="search"
        aria-label={t('searchLabel')}
        placeholder={t('searchHint')}
        value={text}
        maxLength={100}
        autoComplete="off"
        enterKeyHint="search"
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            if (next.trim() !== sent.current) open({ q: next });
          }, PAUSE_MS);
        }}
        className="min-h-12 min-w-0 flex-2 rounded-xl border border-field bg-surface px-4 placeholder:text-ink-2"
      />
      <select
        name="collection"
        aria-label={t('inPlaylist')}
        value={query.collection ?? ''}
        onChange={(e) => open({ collection: e.target.value || undefined })}
        className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4"
      >
        <option value="">{t('anyPlaylist')}</option>
        {playlists.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
    </form>
  );
}
