'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { postJson, type ApiResult } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';
import { Icon } from '@/components/icons';
import { focusInProgress, UploadProgress } from '@/components/studio/upload-progress';
import { quickCheck } from '@/lib/document-kind';
import { focusLost } from '@/lib/focus';
import { resumeKey, uploadFile } from '@/lib/uploader';
import type { EditorAttachment } from '@/server/attachments-view';

type Owner = { lessonId: string } | { collectionId: string };

/** Элементы, на которые возвращается фокус (атрибут data-focus). */
type FocusTarget = 'open' | 'up' | 'down' | 'file';
/**
 * Куда поставить фокус, когда сервер пришлёт обновлённый список: нажатая кнопка
 * может пропасть (строка стала первой, файл подтверждён или удалён, форма
 * добавления скрылась на пределе). origin — где был фокус при нажатии: если
 * человек за это время перешёл к другому элементу, фокус не трогаем.
 */
type PendingFocus = (
  { id: string; prefer: FocusTarget[] } | { removed: string; index: number } | { limit: true }
) & { origin: Element | null };

/** null — действие не начато: идёт другое. */
type Run = (
  action: () => Promise<ApiResult>,
  done: string,
  row: { id: string; index: number },
  focus?: { id: string; prefer: FocusTarget[] } | { removed: string; index: number },
) => Promise<ApiResult | null>;

const MAX_BYTES = 500 * 1024 ** 2;
const ACCEPT =
  '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** После этих ответов список на экране устарел: показываем, что теперь на сервере. */
const STALE = new Set(['changed', 'publish_needs_teacher', 'forbidden']);

/**
 * Название внутри фразы — отдельным направлением текста (FSI … PDI): арабское
 * название не перемешает слова русской фразы, а русское — арабской.
 */
const isolate = (text: string) => `\u2068${text}\u2069`;

/**
 * Ошибка с номером: та же ошибка ещё раз — новое сообщение (новый key у Notice),
 * и экранный диктор прочтёт её снова, а не промолчит.
 */
function useAlert() {
  const seq = useRef(0);
  const [alert, setAlert] = useState<{ text: string; seq: number } | null>(null);
  const show = (text: string | null) =>
    setAlert(text === null ? null : { text, seq: ++seq.current });
  return [alert, show] as const;
}

/**
 * Материалы урока или плейлиста в кабинете: добавить PDF или Word, переименовать,
 * поменять порядок, удалить, подтвердить файл помощника. Что можно — решает
 * сервер (ADR 0013); кнопки, которые сервер всё равно отклонит, не показываются.
 * live — урок или плейлист сейчас виден слушателям: от этого зависят подписи.
 */
export function AttachmentsEditor({
  owner,
  items,
  canPublish,
  max,
  live,
}: {
  owner: Owner;
  items: EditorAttachment[];
  canPublish: boolean;
  max: number;
  live: boolean;
}) {
  const t = useTranslations('studio.materials');
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useAlert();
  const [acting, setActing] = useState(false);
  // до прихода нового списка кнопки заняты: иначе второе нажатие ушло бы по старому порядку
  const [refreshing, startRefresh] = useTransition();
  const busy = acting || refreshing;
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<PendingFocus | null>(null);
  const ownerKind = 'lessonId' in owner ? 'lesson' : 'playlist';

  useEffect(() => {
    const want = pending.current;
    const box = root.current;
    // пока сервер не прислал новый список, ставить фокус рано
    if (refreshing || !want || !box) return;
    if (!focusLost() && document.activeElement !== want.origin) {
      pending.current = null; // человек уже работает в другом месте — не мешаем
      return;
    }
    const rows = [...box.querySelectorAll<HTMLElement>('li[data-id]')];
    const pick = (row: HTMLElement | undefined, f: FocusTarget) =>
      row?.querySelector<HTMLElement>(`[data-focus="${f}"]`) ?? null;
    let target: HTMLElement | null = null;
    if ('limit' in want) {
      if (items.length < max) return; // список ещё прежний
      target = box.querySelector<HTMLElement>('[data-focus="limit"]');
    } else if ('removed' in want) {
      if (items.some((i) => i.id === want.removed)) return;
      target = pick(rows[Math.min(want.index, rows.length - 1)], 'open');
    } else {
      const row = rows.find((r) => r.dataset.id === want.id);
      target = want.prefer.map((f) => pick(row, f)).find((el) => el !== null) ?? null;
    }
    pending.current = null;
    // нужной строки уже нет (её убрали в другой вкладке): начало списка или форма
    (
      target ??
      box.querySelector<HTMLElement>('[data-focus="open"]') ??
      box.querySelector<HTMLElement>('[data-focus="file"], [data-focus="limit"]')
    )?.focus();
  }, [items, max, refreshing]);

  const message = (code: string) =>
    t.has(`errors.${code}`)
      ? t(`errors.${code}` as 'errors.generic', { max })
      : t('errors.generic');
  const refresh = () => startRefresh(() => router.refresh());

  /** Одно действие за раз; успех — в общей строке состояния, ошибка — у своей строки. */
  const run: Run = async (action, done, row, focus) => {
    if (busy) return null;
    const origin = document.activeElement;
    setActing(true);
    setError(null);
    setStatus(t('saving'));
    const r = await action();
    setActing(false);
    if (!r.ok) {
      setStatus(null);
      if (r.error === 'not_found') {
        // файл удалили в другой вкладке: строка пропадёт вместе со своей ошибкой
        setError(message('not_found'));
        pending.current = { removed: row.id, index: row.index, origin };
        refresh();
        return null;
      }
      // файл изменили или подтвердили, пока на него смотрели: показываем, что в нём теперь
      if (STALE.has(r.error)) refresh();
      return r;
    }
    setStatus(done);
    pending.current = focus ? { ...focus, origin } : null;
    refresh();
    return r;
  };

  return (
    <div ref={root} className="flex flex-col gap-4">
      {items.length === 0 ? (
        <p className="text-ink-2">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item, index) => (
            <Row
              key={item.id}
              item={item}
              index={index}
              first={index === 0}
              last={index === items.length - 1}
              canPublish={canPublish}
              live={live}
              ownerKind={ownerKind}
              busy={busy}
              run={run}
              message={message}
            />
          ))}
        </ul>
      )}
      <p role="status" className="text-sm text-ink-2">
        {status}
      </p>
      {error ? (
        <Notice key={error.seq} kind="error">
          {error.text}
        </Notice>
      ) : null}
      {items.length >= max ? (
        <p tabIndex={-1} data-focus="limit" className="text-ink-2">
          {t('limit', { max })}
        </p>
      ) : (
        <AddForm
          owner={owner}
          message={message}
          onStart={() => {
            setStatus(null);
            setError(null);
          }}
          onStale={refresh}
          onAdded={(title) => {
            setStatus(t('added', { title: isolate(title) }));
            // на пределе форма пропадёт вместе с фокусом — переводим его на строку о пределе
            if (items.length + 1 >= max) {
              pending.current = { limit: true, origin: document.activeElement };
            }
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Row({
  item,
  index,
  first,
  last,
  canPublish,
  live,
  ownerKind,
  busy,
  run,
  message,
}: {
  item: EditorAttachment;
  index: number;
  first: boolean;
  last: boolean;
  canPublish: boolean;
  live: boolean;
  ownerKind: 'lesson' | 'playlist';
  busy: boolean;
  run: Run;
  message: (code: string) => string;
}) {
  const t = useTranslations('studio.materials');
  const questionId = useId();
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view');
  // права изменились (файл подтвердили в другой вкладке): открытая форма закрывается
  const shown =
    (mode === 'rename' && !item.canRename) || (mode === 'remove' && !item.canRemove)
      ? 'view'
      : mode;
  const [error, setError] = useAlert();
  const [titleError, setTitleError] = useState<string | null>(null);
  const box = useRef<HTMLLIElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const restore = useRef<'rename' | 'remove' | null>(null);
  const wasShown = useRef(shown);
  // форма закрылась: фокус — на кнопку, которая её открыла, а если кнопки уже нет
  // (или форма закрылась сама) и фокус пропал — на «Открыть» в этой строке
  useEffect(() => {
    const was = wasShown.current;
    wasShown.current = shown;
    if (shown !== 'view' || was === 'view') return;
    const to = restore.current;
    restore.current = null;
    const button =
      to === 'rename' ? renameButton.current : to === 'remove' ? removeButton.current : null;
    if (button) button.focus();
    else if (focusLost()) box.current?.querySelector<HTMLElement>('[data-focus="open"]')?.focus();
  }, [shown]);
  const back = (to: 'rename' | 'remove') => {
    restore.current = to;
    setTitleError(null);
    setMode('view');
  };
  const open = (to: 'rename' | 'remove') => {
    setError(null);
    setMode(to);
  };
  const url = `/api/studio/attachments/${item.id}`;
  const here = { id: item.id, index };
  const title = isolate(item.title);
  const button =
    'min-h-11 rounded-xl border border-line bg-surface px-3 font-semibold text-ink aria-disabled:opacity-70';
  const sr = <span className="sr-only"> «{item.title}»</span>;

  async function act(action: () => Promise<ApiResult>, done: string, focus?: Parameters<Run>[3]) {
    if (busy) return null; // нажатие в занятое время ничего не делает и прежнюю ошибку не стирает
    setError(null);
    const r = await run(action, done, here, focus);
    if (r && !r.ok) setError(message(r.error));
    return r;
  }

  async function rename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const value = String(new FormData(event.currentTarget).get('title') ?? '').trim();
    if (!value) {
      setTitleError(message('title_required'));
      titleInput.current?.focus();
      return;
    }
    setTitleError(null);
    setError(null);
    const r = await run(() => postJson(url, { title: value }, 'PATCH'), t('renamed'), here);
    if (!r) return;
    if (r.ok) back('rename');
    else if (r.error === 'title_required') {
      setTitleError(message(r.error));
      titleInput.current?.focus();
    } else setError(message(r.error));
  }

  return (
    <li
      ref={box}
      data-id={item.id}
      className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
    >
      <div className="flex items-start gap-3">
        <Icon name="file" aria-hidden="true" className="mt-0.5 shrink-0 text-ink-2" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="font-semibold break-words">
            <bdi>{item.title}</bdi>
          </p>
          <p className="text-sm text-ink-2">
            {t(`kind.${item.kind}`)} · <bdi className="tabular-nums">{item.size}</bdi>
          </p>
          {item.verified ? null : (
            <p className="text-sm font-semibold">{t(canPublish ? 'waitingYou' : 'waiting')}</p>
          )}
        </div>
      </div>

      {shown === 'rename' ? (
        <form onSubmit={(e) => void rename(e)} className="flex flex-col gap-3" noValidate>
          <Field
            ref={titleInput}
            label={t('newTitle')}
            name="title"
            defaultValue={item.title}
            maxLength={200}
            required
            autoFocus
            error={titleError}
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" aria-disabled={busy || undefined} className={button}>
              {t('save')}
            </button>
            <button type="button" onClick={() => back('rename')} className={button}>
              {t('cancel')}
            </button>
          </div>
        </form>
      ) : shown === 'remove' ? (
        <div className="flex flex-col gap-2 rounded-xl border border-danger p-3">
          <p id={questionId}>
            {/* слушатели видят файл, только если он подтверждён и урок или плейлист открыт */}
            {t(item.verified && live ? 'confirmRemove' : 'confirmRemoveDraft', { title })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-disabled={busy || undefined}
              aria-describedby={questionId}
              onClick={() =>
                void act(() => postJson(url, {}, 'DELETE'), t('removed', { title }), {
                  removed: item.id,
                  index,
                })
              }
              className="min-h-11 rounded-xl border-2 border-danger bg-surface px-3 font-semibold text-danger aria-disabled:opacity-70"
            >
              {t('confirmYes')}
              {sr}
            </button>
            <button
              type="button"
              autoFocus
              aria-describedby={questionId}
              onClick={() => back('remove')}
              className={button}
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {item.kind === 'pdf' ? (
            <a
              href={`/media/file/${item.id}`}
              target="_blank"
              rel="noopener"
              data-focus="open"
              className={`${button} inline-flex items-center`}
            >
              {t('open')}
              <span className="sr-only">
                {' '}
                «{item.title}» {t('newTab')}
              </span>
            </a>
          ) : (
            // Word браузер не показывает: проверить его можно, только скачав
            <a
              href={`/media/file/${item.id}?download=1`}
              download
              data-focus="open"
              className={`${button} inline-flex items-center gap-2`}
            >
              <Icon name="download" width={18} height={18} aria-hidden="true" />
              {t('download')}
              {sr}
            </a>
          )}
          {first ? null : (
            <button
              type="button"
              aria-disabled={busy || undefined}
              data-focus="up"
              onClick={() =>
                void act(() => postJson(url, { move: 'up' }, 'PATCH'), t('moved'), {
                  id: item.id,
                  prefer: ['up', 'down', 'open'],
                })
              }
              className={button}
            >
              {t('moveUp')}
              {sr}
            </button>
          )}
          {last ? null : (
            <button
              type="button"
              aria-disabled={busy || undefined}
              data-focus="down"
              onClick={() =>
                void act(() => postJson(url, { move: 'down' }, 'PATCH'), t('moved'), {
                  id: item.id,
                  prefer: ['down', 'up', 'open'],
                })
              }
              className={button}
            >
              {t('moveDown')}
              {sr}
            </button>
          )}
          {item.canRename ? (
            <button
              ref={renameButton}
              type="button"
              onClick={() => open('rename')}
              className={button}
            >
              {t('rename')}
              {sr}
            </button>
          ) : null}
          {item.canRemove ? (
            <button
              ref={removeButton}
              type="button"
              onClick={() => open('remove')}
              className={button}
            >
              {t('remove')}
              {sr}
            </button>
          ) : null}
          {!item.verified && canPublish ? (
            <button
              type="button"
              aria-disabled={busy || undefined}
              onClick={() =>
                void act(
                  // подтверждается та версия, которую преподаватель видел (ADR 0013)
                  () => postJson(`${url}/verify`, { seen: item.version }),
                  live ? t('verified', { title }) : t('verifiedDraft', { title, owner: ownerKind }),
                  // кнопка «Подтвердить» пропадёт — фокус на начало той же строки
                  { id: item.id, prefer: ['open'] },
                )
              }
              className="min-h-11 rounded-xl bg-accent px-3 font-semibold text-on-accent aria-disabled:opacity-70"
            >
              {t(live ? 'verify' : 'verifyDraft')}
              {sr}
            </button>
          ) : null}
        </div>
      )}
      {error ? (
        <Notice key={error.seq} kind="error">
          {error.text}
        </Notice>
      ) : null}
      {item.hint ? <p className="text-sm text-ink-2">{t(item.hint)}</p> : null}
    </li>
  );
}

function AddForm({
  owner,
  message,
  onStart,
  onStale,
  onAdded,
}: {
  owner: Owner;
  message: (code: string) => string;
  onStart: () => void;
  /** Список на экране устарел (файлы добавили в другой вкладке): обновить. */
  onStale: () => void;
  onAdded: (title: string) => void;
}) {
  const t = useTranslations('studio.materials');
  const ids = { file: useId() };
  const form = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<'idle' | 'checking' | 'uploading' | 'adding'>('idle');
  const [percent, setPercent] = useState(0);
  const [error, setError] = useAlert();
  const abort = useRef<AbortController | null>(null);
  // файл загружен, а прикрепить не вышло (связь, предел): повтор — без новой загрузки
  const loaded = useRef<{ key: string; assetId: string } | null>(null);
  // ушли со страницы — загрузка останавливается, а её конец уже никого не ждёт
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase !== 'idle') return;
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    const title = String(data.get('title') ?? '').trim();
    // без выбранного файла браузер присылает пустой файл без имени
    if (!(file instanceof File) || (file.size === 0 && file.name === '')) {
      return setError(message('no_file'));
    }
    setError(null);
    onStart(); // прежнее «Файл … добавлен» не должно висеть во время новой загрузки
    setPhase('checking');
    // имя и первые байты — сразу, чтобы не грузить сотни мегабайт неподходящего файла
    let bad: string | null;
    try {
      bad = await quickCheck(file, MAX_BYTES);
    } catch {
      // файл перенесли, удалили или он ещё не скачан из облака: браузер его не прочитает
      bad = 'unreadable';
    }
    if (!alive.current) return;
    if (bad) {
      setPhase('idle');
      return setError(message(bad));
    }
    const key = resumeKey(file, 'document');
    let assetId = loaded.current?.key === key ? loaded.current.assetId : null;
    // полоса с «Остановить» пропадёт, когда загрузка кончится: фокус с неё — на отправку
    let refocus = false;
    if (!assetId) {
      setPercent(0);
      setPhase('uploading');
      abort.current = new AbortController();
      const uploaded = await uploadFile(file, {
        signal: abort.current.signal,
        onProgress: (p) => setPercent(Math.floor((p.sentBytes / p.totalBytes) * 100)),
        purpose: 'document',
      });
      if (!alive.current) return;
      refocus = focusInProgress() || (!uploaded.ok && uploaded.error === 'aborted');
      if (!uploaded.ok) {
        setPhase('idle');
        setError(message(uploaded.error));
        // кнопка «Остановить» пропала — фокус на кнопку, которой загрузку продолжают
        if (refocus) submit.current?.focus();
        return;
      }
      assetId = uploaded.assetId;
      loaded.current = { key, assetId };
    }
    setPhase('adding');
    if (refocus) submit.current?.focus();
    const added = await postJson('/api/studio/attachments', {
      assetId,
      ...owner,
      ...(title ? { title } : {}),
    });
    if (!alive.current) return;
    setPhase('idle');
    if (!added.ok) {
      // файл уже прикреплён к другому месту или его нет — в следующий раз загрузим заново
      if (added.error === 'media_in_use' || added.error === 'media_not_found') {
        loaded.current = null;
      }
      // в другой вкладке добавили файлы до предела: показываем их
      if (added.error === 'too_many') onStale();
      // «не найдено» здесь — сам урок или плейлист: его удалили
      return setError(message(added.error === 'not_found' ? 'owner_gone' : added.error));
    }
    loaded.current = null;
    form.current?.reset();
    // название — каким его сохранил сервер (при повторе после обрыва — прежнее)
    const saved = typeof added.data.title === 'string' ? added.data.title : '';
    onAdded(saved || title || file.name.replace(/\.[a-z0-9]{1,8}$/i, ''));
  }

  const busy = phase !== 'idle';
  return (
    <form
      ref={form}
      onSubmit={(e) => void onSubmit(e)}
      className="flex flex-col gap-4 rounded-2xl border border-line p-4"
      noValidate
    >
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.file} className="font-semibold">
          {t('file')}
        </label>
        <input
          id={ids.file}
          name="file"
          type="file"
          data-focus="file"
          accept={ACCEPT}
          required
          disabled={busy}
          aria-describedby={`${ids.file}-hint`}
          className="min-h-12 rounded-xl border border-field bg-surface p-3 text-ink file:me-3 file:rounded-lg file:border-0 file:bg-surface-2 file:px-3 file:py-2 file:text-ink"
        />
        <p id={`${ids.file}-hint`} className="text-sm text-ink-2">
          {t('fileHint')}
        </p>
      </div>
      {/* readOnly, а не disabled: поле с фокусом (Enter отправил форму) его не теряет */}
      <Field
        label={t('title')}
        hint={t('titleHint')}
        name="title"
        maxLength={200}
        readOnly={busy}
        aria-readonly={busy || undefined}
      />
      {phase === 'uploading' ? (
        <UploadProgress
          percent={percent}
          label={t('progressLabel')}
          text={(p) => t('uploading', { percent: p })}
          pause={t('pause')}
          onPause={() => abort.current?.abort()}
        />
      ) : null}
      {/* строка состояния есть всегда: появившуюся вместе с текстом диктор может пропустить */}
      <p role="status" className="text-ink-2 empty:sr-only">
        {phase === 'adding' ? t('adding') : ''}
      </p>
      {error ? (
        <Notice key={error.seq} kind="error">
          {error.text}
        </Notice>
      ) : null}
      <button
        ref={submit}
        type="submit"
        aria-disabled={busy || undefined}
        className="min-h-12 self-start rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent aria-disabled:opacity-70"
      >
        {t('add')}
      </button>
    </form>
  );
}
