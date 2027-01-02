'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { readDraft, tabStorage, writeDraft } from '@/lib/draft-store';
import { mergeOrder } from '@/lib/merge-order';
import { noteStudioResponse } from '@/lib/session-ended';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { Cover } from '@/components/cover';
import { Icon } from '@/components/icons';
import { useFocusAfter } from '@/components/use-focus-after';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { focusLost } from '@/lib/focus';
import { makeCover } from '@/lib/cover-image';
import { ConfirmButton } from './confirm-button';
import { PRIMARY, SECONDARY } from './styles';
import { useActionError } from './use-action-error';

/** Своя обложка плейлиста; без неё показывается картинка первого урока. */
export function CoverForm({
  id,
  current,
  own,
}: {
  id: string;
  current: string | null;
  own: boolean;
}) {
  const t = useTranslations('cabinet.cover');
  const errorText = useActionError();
  const router = useRouter();
  const input = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body = await makeCover(file).catch(() => null);
      if (!body) return setError(t('unreadable'));
      const response = await fetch(`/api/studio/collections/${id}/cover`, {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg' },
        body,
      });
      noteStudioResponse('/api/studio/collections', response.status);
      if (response.ok) {
        setSaved(true);
        router.refresh();
      } else {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(errorText(data.error ?? 'generic'));
      }
    } catch {
      setError(errorText('generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Cover key={current} src={current} className="max-w-72" />
      <p id={`${input}-hint`} className="text-sm text-ink-2">
        {t(own ? 'hintOwn' : 'hint')}
      </p>
      <label
        htmlFor={input}
        className={`${SECONDARY} cursor-pointer self-start has-focus-visible:outline-3`}
      >
        {busy ? t('uploading') : t(own ? 'change' : 'choose')}
        <input
          id={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-describedby={`${input}-hint`}
          onChange={(e) => void choose(e)}
          className="sr-only"
        />
      </label>
      {own ? (
        <ConfirmButton
          label={t('remove')}
          question={t('removeQuestion')}
          yes={t('removeYes')}
          run={() => postJson(`/api/studio/collections/${id}/cover`, {}, 'DELETE')}
          onDone={() => {
            document.getElementById(input)?.focus(); // кнопка «Убрать» сейчас пропадёт
            router.refresh();
          }}
        />
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {saved ? <Notice kind="success">{t('saved')}</Notice> : null}
    </div>
  );
}

type Item = { id: string; title: string; status: string; hidden: boolean };
const ARROW =
  'grid size-11 scroll-mb-48 place-items-center rounded-xl border border-line bg-surface aria-disabled:opacity-40';
const STEP = 50;

/** Уроки плейлиста: порядок стрелками или номером места, убрать из плейлиста. */
export function PlaylistItems({ id, items }: { id: string; items: Item[] }) {
  const t = useTranslations('cabinet.playlistItems');
  const errorText = useActionError();
  const router = useRouter();
  const [order, setOrder] = useState(items);
  // состав поменялся на сервере (добавили, убрали, пришло из YouTube) — берём его,
  // но порядок, который ещё не сохранили, остаётся
  const [fromServer, setFromServer] = useState(items);
  const key = (list: Item[]) => list.map((i) => `${i.id}:${i.status}`).join();
  /** Урок, который только что убрали: его можно вернуть на то же место. */
  const [undo, setUndo] = useState<{ item: Item; index: number; position: number } | null>(null);
  if (key(items) !== key(fromServer)) {
    setFromServer(items);
    const back = undo && items.find((i) => i.id === undo.item.id);
    if (undo && back && !order.some((i) => i.id === back.id)) {
      // вернули убранный: он встаёт туда, где стоял на экране, даже если порядок не сохранён
      const merged = mergeOrder(order, items).filter((i) => i.id !== back.id);
      merged.splice(undo.index, 0, back);
      setOrder(merged);
    } else setOrder(key(order) === key(fromServer) ? items : mergeOrder(order, items));
  }
  const [shown, setShown] = useState(STEP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const dirty = key(order) !== key(fromServer);
  useLeaveGuard(dirty);

  // строка при переносе или кнопка после действия теряют фокус: возвращаем его на
  // нажатую стрелку, а если её больше нет — на сообщение о том, что вышло
  const pressed = useRef<Element | null>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const button = pressed.current;
    pressed.current = null;
    if (!note || !focusLost()) return;
    if (button instanceof HTMLElement && button.isConnected) button.focus();
    else noteRef.current?.focus({ preventScroll: true });
  }, [note, order]);

  // порядок, который не сохранили в прошлый раз: ушли по ссылке или кнопкой «назад»
  const [restored, setRestored] = useState(false);
  const draftKey = `order:${id}`;
  const loaded = useRef(false);
  const ids = (list: Item[]) => ({ ids: list.map((i) => i.id) });
  useEffect(() => {
    if (loaded.current) {
      writeDraft(tabStorage, draftKey, { value: ids(order), base: ids(fromServer) });
      return;
    }
    loaded.current = true;
    const left = readDraft(tabStorage, draftKey, ids(items));
    if (!left) return;
    const mine = left.value.ids.flatMap((x) => items.find((i) => i.id === x) ?? []);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- черновик есть только в браузере
    setOrder(mergeOrder(mine, items));
    setRestored(true);
  }, [draftKey, order, fromServer, items]);

  function move(from: number, to: number) {
    const item = order[from];
    const target = Math.min(Math.max(0, to), order.length - 1);
    if (!item || target === from) return;
    const next = order.filter((_, i) => i !== from);
    next.splice(target, 0, item);
    pressed.current = document.activeElement;
    setOrder(next);
    setError(null);
    setNote(t('moved', { title: item.title, position: target + 1 }));
    if (target >= shown) setShown(target + 1);
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson(
      `/api/studio/collections/${id}/items`,
      { order: order.map((i) => i.id), base: fromServer.map((i) => i.id) },
      'PUT',
    );
    setBusy(false);
    if (!r.ok) {
      setError(errorText(r.error === 'changed' ? 'order_changed' : r.error));
      if (r.error === 'changed') router.refresh();
      return;
    }
    setFromServer(order);
    setRestored(false);
    setNote(t('saved'));
    router.refresh();
  }

  async function remove(item: Item) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/studio/collections/${id}/items`, { lesson: item.id }, 'DELETE');
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error));
    setUndo({ item, index: order.indexOf(item), position: Number(r.data.position) });
    // остальной порядок, который ещё не сохранили, не теряем
    setOrder((list) => list.filter((i) => i.id !== item.id));
    setFromServer((list) => list.filter((i) => i.id !== item.id));
    setNote(t('removed', { title: item.title }));
    router.refresh();
  }

  async function putBack() {
    if (busy || !undo) return;
    setBusy(true);
    setError(null);
    const { item, position } = undo;
    const r = await postJson(
      `/api/studio/collections/${id}/items`,
      { lesson: item.id, position },
      'PATCH',
    );
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error));
    setNote(t('putBack', { title: item.title }));
    router.refresh();
  }

  const gone = undo && !order.some((i) => i.id === undo.item.id);
  const outcome = (
    <>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <p
        ref={noteRef}
        role="status"
        tabIndex={-1}
        className="text-sm text-ink-2 outline-none empty:sr-only"
      >
        {note}
      </p>
      {gone ? (
        <button
          type="button"
          onClick={() => void putBack()}
          aria-disabled={busy || undefined}
          className={`${SECONDARY} self-start`}
        >
          {t('undo', { title: undo.item.title })}
        </button>
      ) : null}
    </>
  );

  if (order.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
        {outcome}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-2">{t('hint')}</p>
      {restored && dirty ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-4">
          <p role="status">{t('restored')}</p>
          <button
            type="button"
            onClick={() => {
              setOrder(fromServer);
              setRestored(false);
              setNote(t('discarded'));
            }}
            className="min-h-11 self-start text-start text-accent underline underline-offset-4"
          >
            {t('discard')}
          </button>
        </div>
      ) : null}
      <ol className="flex flex-col gap-2">
        {order.slice(0, shown).map((item, i) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-line bg-surface p-3"
          >
            <span className="flex min-w-[min(12rem,100%)] flex-1 flex-col">
              <Link
                href={`/studio/l/${item.id}`}
                className="font-semibold wrap-anywhere hover:underline"
              >
                <bdi>{item.title}</bdi>
              </Link>
              {item.hidden ? <span className="text-sm text-ink-2">{item.status}</span> : null}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <input
                key={i}
                type="text"
                inputMode="numeric"
                defaultValue={i + 1}
                aria-label={t('position', { title: item.title })}
                onBlur={(e) => {
                  const to = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(to)) move(i, to - 1);
                  e.target.value = String(i + 1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                className="h-11 w-16 rounded-xl border border-field bg-bg text-center tabular-nums"
              />
              {([-1, 1] as const).map((by) => (
                <button
                  key={by}
                  type="button"
                  onClick={() => move(i, i + by)}
                  aria-disabled={i + by < 0 || i + by >= order.length || undefined}
                  aria-label={t(by < 0 ? 'up' : 'down', { title: item.title })}
                  className={ARROW}
                >
                  <Icon name={by < 0 ? 'up' : 'down'} />
                </button>
              ))}
              <button
                type="button"
                onClick={() => void remove(item)}
                aria-label={t('remove', { title: item.title })}
                className={ARROW}
              >
                <Icon name="close" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {order.length > shown ? (
        <button
          type="button"
          onClick={() => setShown((n) => n + STEP)}
          className={`${SECONDARY} self-start`}
        >
          {t('more', { count: order.length - shown })}
        </button>
      ) : null}
      {outcome}
      {dirty ? (
        // полоса во всю ширину, а не кнопка поверх стрелок: строка видна целиком или не видна
        <div className="sticky bottom-20 z-20 -mx-4 border-y border-line bg-bg px-4 py-2 sm:mx-0 sm:rounded-2xl sm:border-x lg:bottom-6">
          <button
            type="button"
            onClick={() => void save()}
            aria-disabled={busy || undefined}
            className={PRIMARY}
          >
            {t('saveOrder')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

type Found = { id: string; title: string; status: string };

/** Добавить в плейлист урок, который уже есть на сайте. */
export function AddToPlaylist({ id }: { id: string }) {
  const t = useTranslations('cabinet.addToPlaylist');
  const ts = useTranslations('studio.status');
  const errorText = useActionError();
  const router = useRouter();
  const field = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ items: Found[]; more: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const noteRef = useFocusAfter<HTMLParagraphElement>(note);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote('');
    try {
      const params = new URLSearchParams({ q: query, notIn: id });
      const response = await fetch(`/api/studio/lessons?${params}`);
      noteStudioResponse('/api/studio/lessons', response.status);
      if (!response.ok) throw new Error();
      const data = (await response.json()) as { items: Found[]; more: boolean };
      setFound(data);
      setNote(data.items.length === 0 ? t('nothing') : '');
    } catch {
      setError(errorText('generic'));
    } finally {
      setBusy(false);
    }
  }

  async function add(item: Found) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/studio/collections/${id}/items`, { lessons: [item.id] });
    setBusy(false);
    if (!r.ok) return setError(errorText(r.error));
    setFound((f) => f && { ...f, items: f.items.filter((i) => i.id !== item.id) });
    setNote(t('added', { title: item.title }));
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <form role="search" onSubmit={(e) => void search(e)} className="flex flex-col gap-2">
        <label htmlFor={field} className="font-semibold">
          {t('label')}
        </label>
        <div className="flex gap-2">
          <input
            id={field}
            type="search"
            value={query}
            maxLength={100}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4"
          />
          <button type="submit" aria-disabled={busy || undefined} className={SECONDARY}>
            {t('find')}
          </button>
        </div>
      </form>
      {found && found.items.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {found.items.map((i) => (
            <li
              key={i.id}
              className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold wrap-anywhere">
                  <bdi>{i.title}</bdi>
                </span>
                <span className="text-sm text-ink-2">{ts(i.status as 'draft')}</span>
              </span>
              <button
                type="button"
                onClick={() => void add(i)}
                aria-label={t('add', { title: i.title })}
                className={ARROW}
              >
                <Icon name="plus" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {found?.more ? <p className="text-sm text-ink-2">{t('more')}</p> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <p
        ref={noteRef}
        role="status"
        tabIndex={-1}
        className="text-sm text-ink-2 outline-none empty:sr-only"
      >
        {note}
      </p>
    </div>
  );
}
