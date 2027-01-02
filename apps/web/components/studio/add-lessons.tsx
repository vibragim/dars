'use client';

import { hasVisible, pickText, type Locale } from '@it/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Cover } from '@/components/cover';
import { Icon } from '@/components/icons';
import Link from '@/components/link';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { drafts, looksLikeLinks, newRow, untitled, type AddRow } from '@/lib/add-rows';
import { AUDIO_ACCEPT, byFileName, titleFromFile, uploadErrorKey } from '@/lib/audio-files';
import { formatDuration } from '@/lib/format';
import { noteStudioResponse } from '@/lib/session-ended';
import { uploadFile } from '@/lib/uploader';
import type { PreviewItem } from '@/server/link-import';
import { PlaylistOptions, type PlaylistChoice } from './playlist-options';

const MAX_ROWS = 100;
const POLL_MS = 4000;
const fileKey = (f: File) => `${f.size}:${f.lastModified}:${f.name}`;
const coverOf = (key: string, platform: string) =>
  ({ youtube: '/media/yt/', rutube: '/media/rt/', vk: '/media/vk/' })[platform]?.concat(
    key.slice(key.indexOf(':') + 1),
  ) ?? null;

export type AddLessonsProps = {
  playlists: PlaylistChoice[];
  /** Плейлист, из которого сюда пришли. */
  initialPlaylist: string | null;
  /** Помощник готовит уроки, слушателям их показывает преподаватель. */
  canPublish: boolean;
  /** Хранилище настроено: можно загружать файлы. */
  canFiles: boolean;
  canLinks: boolean;
  /** Языки сайта: из них берётся название урока, который уже есть. */
  locale: Locale;
  main: Locale;
  /** Файлы бросили на страницу: окно надо открыть. */
  onFiles?: () => void;
  /** Сколько строк ещё в работе. */
  onPending?: (count: number) => void;
  /** Всё сделано: что сказать человеку. Без него итог остаётся на месте. */
  onFinish?: (text: string) => void;
};

/**
 * Одно окно для всего, из чего получается урок: аудиофайлы и ссылки на видео.
 * Файл загружается сразу, и всё добавленное сразу становится черновиком, поэтому
 * уйти можно в любой момент. Плейлист и доступ выбирают один раз для всех.
 */
export function AddLessons({
  playlists,
  initialPlaylist,
  canPublish,
  canFiles,
  canLinks,
  locale,
  main,
  onFiles,
  onPending,
  onFinish,
}: AddLessonsProps) {
  const t = useTranslations('cabinet.addLessons');
  const tf = useTranslations('studio.errors');
  const tl = useTranslations('studio.links');
  const ids = useId();
  const [rows, setRows] = useState<AddRow[]>([]);
  /** Те же строки для загрузки, которая идёт, пока страница перерисовывается. */
  const latest = useRef<AddRow[]>([]);
  const files = useRef(new Map<string, { file: File; asset: string | null }>());
  const aborts = useRef(new Map<string, AbortController>());
  const saves = useRef(new Map<string, Promise<boolean>>());
  /** Черновики, которые создаются прямо сейчас: второй раз не создаём. */
  const creating = useRef(new Map<string, Promise<void>>());
  const uploading = useRef<Promise<void> | null>(null);
  const alive = useRef(true);
  const stopWaiting = useRef(false);
  const [percent, setPercent] = useState(0);
  const [text, setText] = useState('');
  const [checking, setChecking] = useState(false);
  const [linkNote, setLinkNote] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [playlist, setPlaylist] = useState(initialPlaylist ?? '');
  const [show, setShow] = useState(false);
  const [stage, setStage] = useState<'upload' | 'save' | 'media' | null>(null);
  const [error, setError] = useState<{ text: string; seq: number } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const linkField = useRef<HTMLTextAreaElement>(null);
  const titles = useRef(new Map<string, HTMLInputElement>());
  const doneRef = useRef<HTMLParagraphElement>(null);

  const moving = rows.filter((r) => r.state === 'queued' || r.state === 'uploading').length;
  useLeaveGuard(moving > 0 || stage !== null);
  useEffect(() => onPending?.(moving), [moving, onPending]);

  const fail = (message: string) => setError((e) => ({ text: message, seq: (e?.seq ?? 0) + 1 }));
  const change = (fn: (list: AddRow[]) => AddRow[]) => {
    latest.current = fn(latest.current);
    setRows(latest.current);
  };
  const patch = (key: string, next: Partial<AddRow>) =>
    change((list) => list.map((r) => (r.key === key ? { ...r, ...next } : r)));
  const find = (key: string) => latest.current.find((r) => r.key === key);

  /** Черновик из строки: файл уже загружен или у ролика появилось название. */
  function create(key: string): Promise<void> {
    return creating.current.get(key) ?? during([key], createNow(key));
  }

  function during(keys: string[], work: Promise<void>): Promise<void> {
    const all = work.finally(() => keys.forEach((k) => creating.current.delete(k)));
    for (const k of keys) creating.current.set(k, all);
    return all;
  }

  async function createNow(key: string): Promise<void> {
    const row = find(key);
    if (!row || row.lesson || !hasVisible(row.title)) return;
    const title = row.title.trim();
    if (row.kind === 'file') {
      const r = await postJson('/api/studio/lessons', {
        title,
        collectionId: null,
        assetId: files.current.get(key)?.asset,
      });
      if (!r.ok) {
        // файла на сервере больше нет или он занят: в следующий раз загружаем заново
        const held = files.current.get(key);
        if (held && (r.error === 'media_not_found' || r.error === 'media_in_use'))
          held.asset = null;
        return patch(key, { state: 'error', error: r.error });
      }
      return born(key, String(r.data.id), String(r.data.seen), title);
    }
    await importLinks([{ ...row, title }]);
  }

  /** Урок создан. Строку успели убрать — черновик тоже не нужен. */
  function born(key: string, lesson: string, seen: string, saved: string) {
    if (!find(key)) return void postJson(`/api/studio/lessons/${lesson}`, {}, 'DELETE');
    patch(key, { lesson, seen, saved, state: 'draft', error: null });
  }

  async function importLinks(list: AddRow[], report: string[] = []) {
    const r = await postJson('/api/studio/import/links', {
      items: list.map((i) => ({ link: i.source, title: i.title })),
      report,
      target: { kind: 'videos' },
    });
    if (!r.ok) {
      for (const i of list) patch(i.key, { state: 'error', error: r.error });
      return;
    }
    const at = (n: number) => list[n - 1]!;
    const data = r.data as {
      added: Array<{ n: number; id: string; seen: string }>;
      skipped: Array<{ n: number }>;
      failed: Array<{ n: number; error: string }>;
    };
    for (const a of data.added) born(at(a.n).key, a.id, a.seen, at(a.n).title);
    for (const s of data.skipped) patch(at(s.n).key, { state: 'exists' });
    for (const f of data.failed) {
      // ошибки из report идут после строк окна: у них своих номеров в list нет
      if (list[f.n - 1]) patch(at(f.n).key, { state: 'error', error: f.error });
    }
  }

  /** Загружаем по очереди: так на мобильной связи быстрее появляется первый урок. */
  function startUploads() {
    uploading.current ??= (async () => {
      await null; // пустая очередь не должна закончиться раньше, чем её запомнили
      for (;;) {
        const row = latest.current.find((r) => r.kind === 'file' && r.state === 'queued');
        const held = row && files.current.get(row.key);
        if (!row || !held || !alive.current) break;
        setPercent(0);
        patch(row.key, { state: 'uploading', error: null });
        const abort = new AbortController();
        aborts.current.set(row.key, abort);
        const up = held.asset
          ? { ok: true as const, assetId: held.asset }
          : await uploadFile(held.file, {
              signal: abort.signal,
              onProgress: (p) => setPercent(Math.floor((p.sentBytes / p.totalBytes) * 100)),
            });
        aborts.current.delete(row.key);
        if (!alive.current) break;
        if (up.ok) {
          held.asset = up.assetId;
          patch(row.key, { state: 'uploaded' });
          await create(row.key);
          continue;
        }
        patch(row.key, { state: 'error', error: up.error });
        // вышли из кабинета или занято слишком много загрузок: остальных ждёт то же самое
        if (up.error === 'unauthorized' || up.error === 'too_many_uploads') {
          change((list) =>
            list.map((r) => (r.state === 'queued' ? { ...r, state: 'error', error: up.error } : r)),
          );
        }
      }
      uploading.current = null;
    })();
  }

  function addFiles(list: readonly File[]) {
    if (list.length === 0 || stage) return;
    setError(null);
    setDone(null);
    const have = new Set(latest.current.map((r) => r.key));
    const fresh = byFileName(list).filter((f) => !have.has(fileKey(f)));
    if (latest.current.length + fresh.length > MAX_ROWS)
      return fail(t('tooMany', { max: MAX_ROWS }));
    for (const file of fresh) files.current.set(fileKey(file), { file, asset: null });
    change((old) => [
      ...old,
      ...fresh.map((f) =>
        newRow({ key: fileKey(f), kind: 'file', source: f.name, title: titleFromFile(f.name) }),
      ),
    ]);
    startUploads();
  }

  async function addLinks(value: string) {
    if (checking || stage || !value.trim()) return;
    setChecking(true);
    setLinkError(null);
    setLinkNote('');
    setDone(null);
    const problem = (code: string) =>
      setLinkError(tl.has(`errors.${code}`) ? tl(`errors.${code}`) : tl('errors.generic'));
    const r = await postJson('/api/studio/import/links/preview', { text: value });
    if (!r.ok) {
      setChecking(false);
      return problem(r.error);
    }
    const found = (r.data as unknown as { items: PreviewItem[] }).items;
    const count = (s: PreviewItem['status']) => found.filter((i) => i.status === s).length;
    const have = new Set(latest.current.map((x) => x.key));
    const fresh = found.flatMap((i): AddRow[] => {
      if (i.status === 'repeat') return [];
      const key = i.status === 'error' ? `error:${i.input}` : i.key;
      if (have.has(key)) return [];
      const base = { key, kind: 'link' as const, source: i.link ?? i.input };
      if (i.status === 'error') return [newRow({ ...base, state: 'error', error: i.error })];
      if (i.status === 'exists') {
        const { id, title, deleted } = i.lesson;
        return [
          newRow({
            ...base,
            state: 'exists',
            title: pickText(title, locale, main),
            exists: { id, deleted },
          }),
        ];
      }
      return [
        newRow({
          ...base,
          title: i.title ?? '',
          short: i.short,
          seconds: i.durationSec,
          cover: coverOf(i.key, i.platform),
          state: i.title === null ? 'waiting' : 'uploaded',
        }),
      ];
    });
    if (latest.current.length + fresh.length > MAX_ROWS) {
      setChecking(false);
      return setLinkError(t('tooMany', { max: MAX_ROWS }));
    }
    change((old) => [...old, ...fresh]);
    setText('');
    setLinkNote(
      tl('summary', {
        ready: count('ready'),
        exists: count('exists'),
        repeats: count('repeat'),
        errors: count('error'),
      }),
    );
    const ready = fresh.filter((i) => i.state === 'uploaded');
    const report = fresh.flatMap((i) =>
      i.state === 'error' && i.error !== 'not_link' ? [i.source] : [],
    );
    if (ready.length > 0) {
      await during(
        ready.map((i) => i.key),
        importLinks(ready, report),
      );
    }
    setChecking(false);
    const untitledLink = fresh.find((i) => i.state === 'waiting');
    if (untitledLink) titles.current.get(untitledLink.key)?.focus();
  }

  /** Название на сервере — такое же, как в поле. Запросы одной строки идут друг за другом. */
  function saveTitle(key: string): Promise<boolean> {
    const next = (saves.current.get(key) ?? Promise.resolve(true)).then(async () => {
      await creating.current.get(key);
      const row = find(key);
      if (!row) return true;
      if (!hasVisible(row.title)) return false;
      if (!row.lesson) {
        // ролик или файл ждал названия
        if (row.state === 'waiting' || row.state === 'uploaded') await create(key);
        return true;
      }
      const title = row.title.trim();
      if (title === row.saved) return true;
      const r = await postJson(
        `/api/studio/lessons/${row.lesson}`,
        { title, base: { title: row.saved }, ...(row.seen ? { seen: row.seen } : {}) },
        'PATCH',
      );
      if (!r.ok) {
        // название изменил кто-то другой: «Ещё раз» поставит это вместо его
        const current = r.data?.current as { title?: string } | undefined;
        patch(key, { error: r.error, ...(current?.title ? { saved: current.title } : {}) });
        return false;
      }
      const seen = typeof r.data.seen === 'string' ? r.data.seen : null;
      patch(key, { saved: title, seen, error: null });
      return true;
    });
    saves.current.set(key, next);
    return next;
  }

  async function remove(row: AddRow) {
    if (stage) return;
    aborts.current.get(row.key)?.abort();
    files.current.delete(row.key);
    change((list) => list.filter((r) => r.key !== row.key));
    // строка пропала вместе с кнопкой: фокус — туда, откуда добавляют
    (row.kind === 'file' ? chooser : linkField).current?.focus();
    if (!row.lesson) return;
    const r = await postJson(`/api/studio/lessons/${row.lesson}`, {}, 'DELETE');
    if (!r.ok && r.error !== 'not_found') {
      change((list) => [...list, row]);
      fail(t('removeFailed', { title: row.title }));
    }
  }

  /** Ролик уже был уроком и лежит в корзине: второй из него не создать, этот — вернуть. */
  async function putBack(row: AddRow) {
    if (!row.exists || stage) return;
    const { id } = row.exists;
    const r = await postJson('/api/studio/trash/restore', { kind: 'lesson', id });
    if (!r.ok) return fail(t('putBackFailed'));
    patch(row.key, { exists: { id, deleted: false } });
    linkField.current?.focus();
  }

  function retry(row: AddRow) {
    setError(null);
    if (row.lesson) return void saveTitle(row.key);
    if (row.kind === 'file') {
      patch(row.key, { state: 'queued', error: null });
      return startUploads();
    }
    change((list) => list.filter((r) => r.key !== row.key));
    void addLinks(row.source);
  }

  /** Ждём, пока сайт обработает аудио: показать можно только готовый файл. */
  async function readyFiles(lessons: string[]): Promise<string[]> {
    const ready = new Set<string>();
    let left = lessons;
    stopWaiting.current = false;
    while (left.length > 0 && alive.current && !stopWaiting.current) {
      try {
        const response = await fetch(`/api/studio/lessons/media?ids=${left.join(',')}`);
        noteStudioResponse('/api/studio/lessons/media', response.status);
        if (response.status >= 400 && response.status < 500) break;
        const data = (await response.json()) as {
          items: Array<{ id: string; media: string | null }>;
        };
        const now = new Map(data.items.map((i) => [i.id, i.media]));
        for (const id of left) if (now.get(id) === 'ready') ready.add(id);
        // удалён или не обработался — ждать нечего
        left = left.filter((id) => !['ready', 'failed', undefined].includes(now.get(id) as string));
      } catch {
        // связь пропала: попробуем ещё раз
      }
      if (left.length > 0) await new Promise((next) => setTimeout(next, POLL_MS));
    }
    return [...ready];
  }

  async function finish() {
    if (stage || checking) return;
    setError(null);
    setStage('upload');
    await uploading.current;
    const stop = (message: string) => {
      setStage(null);
      fail(message);
    };
    if (!alive.current) return;
    const nameless = untitled(latest.current);
    if (nameless.length > 0) {
      for (const r of nameless) patch(r.key, { error: 'title_required' });
      stop(t('untitled', { count: nameless.length }));
      titles.current.get(nameless[0]!.key)?.focus();
      return;
    }
    setStage('save');
    const saved = await Promise.all(
      latest.current
        // ссылка с ошибкой и незагруженный файл остаются в окне и не мешают остальным
        .filter((r) => r.lesson !== null || (r.state !== 'exists' && r.state !== 'error'))
        .map((r) => saveTitle(r.key)),
    );
    const made = drafts(latest.current);
    if (saved.includes(false)) return stop(t('titlesFailed'));
    if (made.length === 0) return stop(t('nothing'));
    const long = made.filter((r) => !r.short);
    if (playlist && long.length > 0) {
      const r = await postJson(`/api/studio/collections/${playlist}/items`, {
        lessons: long.map((i) => i.lesson),
      });
      if (!r.ok) return stop(t('playlistFailed'));
    }
    let live = 0;
    if (show && canPublish) {
      const publish = async (list: typeof made) => {
        const lessons = list.flatMap((i) => (i.seen ? [{ id: i.lesson, seen: i.seen }] : []));
        if (lessons.length === 0) return;
        const r = await postJson('/api/studio/lessons/bulk', { action: 'publish', lessons });
        if (r.ok) live += Number(r.data.done);
      };
      await publish(made.filter((i) => i.kind === 'link'));
      const audio = made.filter((i) => i.kind === 'file');
      if (audio.length > 0) {
        setStage('media');
        const ready = await readyFiles(audio.map((i) => i.lesson));
        if (!alive.current) return;
        await publish(audio.filter((i) => ready.includes(i.lesson)));
      }
    }
    setStage(null);
    const broken = latest.current.filter((r) => r.state === 'error');
    const summary = [
      t('added', { count: made.length }),
      live > 0 ? t('live', { count: live }) : '',
      made.length > live
        ? t(canPublish ? 'left' : 'leftHelper', { count: made.length - live })
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    // то, что не вышло, остаётся в окне с причиной
    change(() => broken);
    for (const key of files.current.keys()) {
      if (!broken.some((b) => b.key === key)) files.current.delete(key);
    }
    setText('');
    setLinkNote('');
    setShow(false);
    if (broken.length === 0 && onFinish) return onFinish(summary);
    setDone(summary);
    requestAnimationFrame(() => doneRef.current?.focus());
  }

  // ушли со страницы — загрузка останавливается
  useEffect(() => {
    alive.current = true;
    const running = aborts.current;
    return () => {
      alive.current = false;
      for (const a of running.values()) a.abort();
    };
  }, []);

  // файлы можно бросить в любое место страницы, а не только в рамку
  const drop = useRef<(list: File[]) => void>(() => {});
  useEffect(() => {
    drop.current = (list) => {
      onFiles?.();
      addFiles(list);
    };
  });
  useEffect(() => {
    if (!canFiles) return;
    const has = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const drag = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault(); // иначе браузер откроет файл вместо страницы
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const take = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      setOver(false);
      drop.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragover', drag);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', take);
    return () => {
      window.removeEventListener('dragover', drag);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', take);
    };
  }, [canFiles]);

  const errorOf = (row: AddRow): string => {
    const code = row.error ?? 'generic';
    if (code === 'changed_elsewhere' || code === 'publish_needs_teacher')
      return t('changedElsewhere');
    if (row.kind === 'file') return tf(uploadErrorKey(code));
    if (tl.has(`itemErrors.${code}`)) return tl(`itemErrors.${code}`);
    return tl.has(`errors.${code}`) ? tl(`errors.${code}`) : tl('errors.generic');
  };
  const stateText = (row: AddRow): string =>
    row.state === 'queued'
      ? t('queued')
      : row.state === 'uploading'
        ? t('uploading', { percent })
        : row.state === 'draft'
          ? t('draft')
          : !hasVisible(row.title)
            ? t('needTitle')
            : t('creating');

  /** Закрытый ролик или чужой сайт повтор не исправит. */
  const canRetry = (row: AddRow) =>
    row.error !== null &&
    row.error !== 'title_required' &&
    (row.kind === 'file' ||
      row.lesson !== null ||
      ['unavailable', 'internal'].includes(row.error) ||
      !tl.has(`itemErrors.${row.error}`));
  const active = rows.find((r) => r.state === 'uploading');
  const finished = rows.filter((r) => r.state === 'draft').length;
  const usable = rows.some((r) => r.state !== 'exists' && r.state !== 'error');

  return (
    <div className="flex flex-col gap-5">
      {done ? (
        <p
          ref={doneRef}
          tabIndex={-1}
          role="status"
          className="rounded-2xl border border-success p-4 text-success outline-none"
        >
          {done}{' '}
          <Link href="/studio/materials" className="font-semibold underline underline-offset-4">
            {t('toMaterials')}
          </Link>
        </p>
      ) : null}
      <div className={`grid gap-4 ${canLinks && canFiles ? 'md:grid-cols-2' : ''}`}>
        {canFiles ? (
          <div
            className={`flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-5 text-center ${over ? 'border-accent bg-surface-2' : 'border-field'}`}
          >
            <Icon name="headphones" width={28} height={28} className="text-accent" />
            <p className="hidden font-semibold lg:block">{t(over ? 'dropNow' : 'drop')}</p>
            <label
              htmlFor={`${ids}-files`}
              className={`${rows.length === 0 ? PRIMARY : SECONDARY} cursor-pointer has-focus-visible:outline-3 ${stage ? 'opacity-70' : ''}`}
            >
              {t('chooseFiles')}
              <input
                ref={chooser}
                id={`${ids}-files`}
                type="file"
                multiple
                accept={AUDIO_ACCEPT}
                aria-describedby={`${ids}-files-hint`}
                onChange={(e) => {
                  const picked = [...(e.target.files ?? [])];
                  e.target.value = '';
                  addFiles(picked);
                }}
                className="sr-only"
              />
            </label>
            <p id={`${ids}-files-hint`} className="text-sm text-ink-2">
              {t('filesHint')}
            </p>
          </div>
        ) : (
          <p role="alert" className="rounded-2xl border border-danger p-4 text-danger">
            {t('noStorage')}
          </p>
        )}
        {canLinks ? (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!text.trim()) return setLinkError(tl('errors.empty'));
              void addLinks(text);
            }}
            className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4"
          >
            <label htmlFor={`${ids}-links`} className="font-semibold">
              {t('links')}
            </label>
            <textarea
              ref={linkField}
              id={`${ids}-links`}
              rows={2}
              dir="auto"
              spellCheck={false}
              autoComplete="off"
              maxLength={60_000}
              placeholder="https://"
              aria-describedby={`${ids}-links-hint`}
              value={text}
              readOnly={checking}
              onChange={(e) => {
                setText(e.target.value);
                setLinkError(null);
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                // вставили ссылку в пустое поле: проверяем сразу, без кнопки
                if (text.trim() || !looksLikeLinks(pasted)) return;
                e.preventDefault();
                setText(pasted);
                void addLinks(pasted);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void addLinks(text);
              }}
              className="flex-1 rounded-xl border border-field bg-bg px-4 py-3"
            />
            <p id={`${ids}-links-hint`} className="text-sm text-ink-2">
              {t('linksHint')}
            </p>
            {linkError ? <Notice kind="error">{linkError}</Notice> : null}
            <p role="status" className="text-sm text-ink-2 empty:sr-only">
              {checking ? tl('checking') : linkNote}
            </p>
            <button
              type="submit"
              aria-disabled={checking || undefined}
              className={`${SECONDARY} self-start`}
            >
              {t('addLink')}
            </button>
          </form>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <ul aria-label={t('list')} className="flex flex-col gap-3">
          {rows.map((r) => (
            <li
              key={r.key}
              className={`grid grid-cols-[5rem_minmax(0,1fr)_2.75rem] items-start gap-3 rounded-2xl border bg-surface p-3 sm:grid-cols-[8rem_minmax(0,1fr)_2.75rem] ${r.error ? 'border-danger' : 'border-line'}`}
            >
              <Cover
                key={r.lesson}
                src={r.lesson ? r.cover : null}
                audio={r.kind === 'file'}
                badge={r.seconds ? formatDuration(r.seconds) : null}
              />
              <div className="flex min-w-0 flex-col gap-1.5">
                {r.exists || r.state === 'exists' ? (
                  <>
                    <p className="font-semibold wrap-anywhere">
                      <bdi>{r.title || r.source}</bdi>
                    </p>
                    <p className="text-sm text-ink-2">
                      {t(r.exists?.deleted ? 'inTrash' : 'exists')}
                    </p>
                    {r.exists?.deleted ? (
                      <button
                        type="button"
                        onClick={() => void putBack(r)}
                        className="min-h-11 self-start text-sm font-semibold text-accent underline underline-offset-4"
                      >
                        {t('putBack')}
                      </button>
                    ) : r.exists ? (
                      <Link
                        href={`/studio/l/${r.exists.id}`}
                        className="inline-flex min-h-11 items-center self-start text-sm text-accent underline underline-offset-4"
                      >
                        {tl('openLesson')}
                      </Link>
                    ) : null}
                  </>
                ) : r.kind === 'link' && r.state === 'error' ? (
                  <p dir="ltr" className="text-sm break-all text-ink-2">
                    {r.source}
                  </p>
                ) : (
                  <>
                    <input
                      ref={(el) => {
                        if (el) titles.current.set(r.key, el);
                        else titles.current.delete(r.key);
                      }}
                      aria-label={t('titleOf', { source: r.source })}
                      placeholder={t('titleHint')}
                      value={r.title}
                      maxLength={300}
                      dir="auto"
                      readOnly={stage !== null}
                      aria-invalid={r.error === 'title_required' || undefined}
                      onChange={(e) =>
                        patch(r.key, {
                          title: e.target.value,
                          ...(r.error === 'title_required' ? { error: null } : {}),
                        })
                      }
                      onBlur={() => void saveTitle(r.key)}
                      className="min-h-11 w-full min-w-0 rounded-xl border border-field bg-bg px-3"
                    />
                    {r.kind === 'file' ? (
                      <p className="text-sm break-all text-ink-2">{r.source}</p>
                    ) : null}
                  </>
                )}
                {r.state === 'uploading' ? (
                  <progress
                    value={percent}
                    max={100}
                    aria-label={t('progress', { source: r.source })}
                    className="h-2 w-full appearance-none overflow-hidden rounded-full bg-surface-2 [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-surface-2 [&::-webkit-progress-value]:bg-accent"
                  />
                ) : null}
                {r.error ? (
                  <p className="text-sm text-danger">{errorOf(r)}</p>
                ) : r.state === 'exists' ? null : (
                  <p
                    className={`flex items-center gap-1 text-sm ${r.state === 'draft' ? 'text-success' : 'text-ink-2'}`}
                  >
                    {r.state === 'draft' ? (
                      <Icon name="check" width={16} height={16} className="shrink-0" />
                    ) : null}
                    {stateText(r)}
                  </p>
                )}
                {canRetry(r) ? (
                  <button
                    type="button"
                    onClick={() => retry(r)}
                    className="min-h-11 self-start text-sm font-semibold text-accent underline underline-offset-4"
                  >
                    {t('retry')}
                    <span className="sr-only"> «{r.title || r.source}»</span>
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => void remove(r)}
                aria-disabled={stage !== null || undefined}
                aria-label={t('remove', { title: r.title || r.source })}
                className="grid size-11 place-items-center rounded-full text-ink-2 hover:bg-surface-2 aria-disabled:opacity-60"
              >
                <Icon name="close" width={18} height={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {/* диктору — по шагам, а не каждый процент */}
      <p role="status" className="sr-only">
        {active ? t('uploadingNow', { source: active.source, done: finished }) : ''}
      </p>
      {usable ? (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label htmlFor={`${ids}-playlist`} className="font-semibold">
                {t('playlist')}
              </label>
              <select
                id={`${ids}-playlist`}
                value={playlist}
                disabled={stage !== null}
                onChange={(e) => setPlaylist(e.target.value)}
                className="min-h-12 w-full min-w-0 rounded-xl border border-field bg-surface px-4"
              >
                <option value="">{t('noPlaylist')}</option>
                <PlaylistOptions playlists={playlists} />
              </select>
              {playlist && rows.some((r) => r.short) ? (
                <p className="text-sm text-ink-2">{t('shortsNote')}</p>
              ) : null}
            </div>
            {canPublish ? (
              <fieldset disabled={stage !== null} className="flex flex-col">
                <legend className="mb-1 font-semibold">{t('access')}</legend>
                {[false, true].map((v) => (
                  <label
                    key={String(v)}
                    className="flex min-h-11 cursor-pointer items-center gap-3"
                  >
                    <input
                      type="radio"
                      name={`${ids}-access`}
                      checked={show === v}
                      onChange={() => setShow(v)}
                      className="size-5 shrink-0 accent-accent"
                    />
                    {t(v ? 'showNow' : 'keepDraft')}
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="self-end text-ink-2">{t('helper')}</p>
            )}
          </div>
          <p className="text-sm text-ink-2">{t(onFinish ? 'closeHint' : 'leaveHint')}</p>
        </>
      ) : null}
      {error ? (
        <Notice key={error.seq} kind="error">
          {error.text}
        </Notice>
      ) : null}
      {usable ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void finish()}
            aria-disabled={stage !== null || checking || undefined}
            aria-busy={stage !== null || undefined}
            className={PRIMARY}
          >
            {t('done')}
          </button>
          <p role="status" className="text-ink-2 empty:sr-only">
            {stage ? t(`stage.${stage}`) : ''}
          </p>
          {stage === 'media' ? (
            <button
              type="button"
              onClick={() => {
                stopWaiting.current = true;
              }}
              className={SECONDARY}
            >
              {t('dontWait')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
