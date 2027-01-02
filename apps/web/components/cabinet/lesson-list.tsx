'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import { postJson } from '@/components/auth/api';
import { Cover } from '@/components/cover';
import { Icon } from '@/components/icons';
import Link from '@/components/link';
import { LessonEditForm } from '@/components/studio/lesson-edit-form';
import { MediaBadge } from '@/components/studio/status-badge';
import { useFocusAfter } from '@/components/use-focus-after';
import { copyLink } from '@/lib/copy-link';
import { accessOf, type Access } from '@/lib/lesson-form';
import { lessonHref } from '@/lib/lesson-filter';
import { AccessMenu } from './access-menu';
import { ConfirmButton } from './confirm-button';
import { Modal } from './modal';
import { Popover, POPOVER_ITEM } from './popover';
import { Toast, useToast } from './toast';
import { useActionError } from './use-action-error';

export type LessonRow = {
  id: string;
  slug: string;
  title: string;
  /** Название и описание на основном языке — для быстрой правки. */
  text: { title: string; description: string };
  cover: string | null;
  audio: boolean;
  time: string | null;
  added: string;
  status: 'draft' | 'review' | 'scheduled' | 'published' | 'archived';
  /** Плейлисты урока: уроков «01 - Введение» на сайте десятки. */
  playlists: string[];
  media: 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed' | null;
  /** Версия урока на экране (ADR 0025). */
  seen: string;
  canTrash: boolean;
};

type Action = 'publish' | 'unpublish' | 'trash';
const ACTIONS: readonly Action[] = ['publish', 'unpublish', 'trash'];
const ROW =
  'grid items-start gap-x-3 gap-y-2 border-t border-line p-3 first:border-0 lg:grid-cols-[1.25rem_8.5rem_minmax(0,1fr)_10.5rem_6.5rem_2.75rem] lg:items-center lg:gap-x-4 lg:px-4';

/**
 * Уроки в «Материалах», как в Творческой студии: обложка, доступ прямо в строке,
 * быстрая правка названия и действия сразу с несколькими уроками. Строка после
 * действия остаётся на месте: видно, что вышло, и можно отменить.
 */
export function LessonList({
  items,
  list,
  playlists,
  canPublish,
  empty,
}: {
  items: LessonRow[];
  /** Открытый список — чтобы со страницы урока вернуться в него же. */
  list: string;
  playlists: Array<{ id: string; title: string }>;
  canPublish: boolean;
  /** Вместо пустого списка. Сообщение «Опубликовано: 5» остаётся и под ним. */
  empty: ReactNode;
}) {
  const t = useTranslations('cabinet.bulk');
  const tl = useTranslations('cabinet.lessonList');
  const ta = useTranslations('cabinet.access');
  const errorText = useActionError();
  const router = useRouter();
  const into = useId();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** На телефоне флажки мешают читать: их включает «Выбрать». */
  const [picking, setPicking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const resultRef = useFocusAfter<HTMLParagraphElement>(result);
  /** Что изменили в строках, пока страница не обновилась. */
  const [access, setAccess] = useState<ReadonlyMap<string, Access>>(new Map());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState(items);
  if (items !== fresh) {
    setFresh(items);
    setAccess(new Map());
    setGone(new Set());
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<LessonRow | null>(null);
  const { toast, show, hide } = useToast();
  // список сменился (фильтр, страница) — отметки прежних уроков не действуют
  const shown = items.filter((i) => !gone.has(i.id));
  const chosen = shown.filter((i) => picked.has(i.id));
  const all = chosen.length === shown.length;

  const pick = (ids: string[], on: boolean) => {
    setResult(null);
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const stateOf = (item: LessonRow) => access.get(item.id) ?? accessOf(item.status);

  async function change(item: LessonRow, to: Access, from: Access | null) {
    if (busy) return;
    setBusy(item.id);
    const url = `/api/studio/lessons/${item.id}`;
    const r =
      to === 'published'
        ? await postJson(`${url}/publish`, { seen: item.seen })
        : await postJson(`${url}/unpublish`, { to });
    setBusy(null);
    if (!r.ok) {
      show(errorText(r.error), { bad: true });
      if (r.error === 'changed') router.refresh();
      return;
    }
    setAccess((prev) => new Map(prev).set(item.id, to));
    show(
      tl('accessChanged', { title: item.title, state: ta(`${to}.label`) }),
      from ? { undo: () => void change(item, from, null) } : {},
    );
  }

  async function trash(item: LessonRow) {
    if (busy) return;
    const was = stateOf(item);
    setBusy(item.id);
    const r = await postJson(`/api/studio/lessons/${item.id}`, {}, 'DELETE');
    setBusy(null);
    if (!r.ok) return show(errorText(r.error), { bad: true });
    setGone((prev) => new Set(prev).add(item.id));
    show(tl('trashed', { title: item.title }), { undo: () => void putBack(item, was) });
  }

  async function putBack(item: LessonRow, was: Access) {
    const r = await postJson('/api/studio/trash/restore', { kind: 'lesson', id: item.id });
    if (!r.ok) return show(errorText(r.error), { bad: true });
    setGone((prev) => new Set([...prev].filter((id) => id !== item.id)));
    // из корзины опубликованный урок возвращается скрытым
    if (was === 'published') {
      setAccess((prev) => new Map(prev).set(item.id, 'archived'));
      await change(item, 'published', null);
    } else show(tl('restored', { title: item.title }));
  }

  async function copy(item: LessonRow) {
    const ok = await copyLink(`/l/${item.slug}`);
    show(tl(ok ? 'copied' : 'notCopied'), { bad: !ok });
  }

  async function addTo(id: string) {
    const target = playlists.find((p) => p.id === id);
    if (!target || busy) return;
    setBusy('bulk');
    const r = await postJson(`/api/studio/collections/${id}/items`, {
      lessons: chosen.map((i) => i.id),
    });
    setBusy(null);
    if (!r.ok) return show(errorText(r.error), { bad: true });
    setPicked(new Set());
    setResult(tl('addedTo', { title: target.title, count: Number(r.data.added) }));
    router.refresh();
  }

  const check = picking ? 'grid' : 'hidden lg:grid';
  return (
    <div className="flex flex-col gap-3">
      {shown.length === 0 ? empty : null}
      {shown.length > 0 ? (
        <div className="flex items-center justify-between gap-3 lg:hidden">
          {picking ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={all}
                onChange={(e) =>
                  pick(
                    shown.map((i) => i.id),
                    e.target.checked,
                  )
                }
                className="size-5 accent-accent"
              />
              {t('all', { count: shown.length })}
            </label>
          ) : null}
          <button
            type="button"
            aria-pressed={picking}
            onClick={() => {
              setPicking(!picking);
              setPicked(new Set());
            }}
            className="ms-auto min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-semibold aria-pressed:border-accent aria-pressed:text-accent"
          >
            {tl(picking ? 'stopPicking' : 'pick')}
          </button>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <div className="rounded-2xl border border-line bg-surface">
          <div className={`${ROW} hidden py-2 text-sm text-ink-2 lg:grid`}>
            <input
              type="checkbox"
              aria-label={t('all', { count: shown.length })}
              checked={all}
              onChange={(e) =>
                pick(
                  shown.map((i) => i.id),
                  e.target.checked,
                )
              }
              className="size-5 accent-accent"
            />
            <span aria-hidden="true" className="col-span-2">
              {tl('lesson')}
            </span>
            <span aria-hidden="true">{tl('access')}</span>
            <span aria-hidden="true">{tl('added')}</span>
          </div>
          <ul>
            {shown.map((item) => {
              const state = stateOf(item);
              // опубликованное меняет только преподаватель
              const canEdit = canPublish || state !== 'published';
              return (
                <li
                  key={item.id}
                  className={`${ROW} ${picking ? 'grid-cols-[1.25rem_6rem_minmax(0,1fr)_2.75rem]' : 'grid-cols-[7rem_minmax(0,1fr)_2.75rem]'} has-[input:checked]:bg-surface-2/50 lg:border-t!`}
                >
                  {/* подпись вокруг флажка — чтобы палец попадал: сам он 20 точек */}
                  <label className={`${check} -m-3 size-11 cursor-pointer place-items-center`}>
                    <input
                      type="checkbox"
                      aria-label={t('pick', { title: item.title })}
                      checked={picked.has(item.id)}
                      onChange={(e) => pick([item.id], e.target.checked)}
                      className="size-5 accent-accent"
                    />
                  </label>
                  {/* та же ссылка, что на названии: диктору и клавиатуре хватит одной */}
                  <Link href={lessonHref(item.id, list)} tabIndex={-1} aria-hidden="true">
                    <Cover src={item.cover} audio={item.audio} badge={item.time} />
                  </Link>
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex items-start gap-1">
                      <Link
                        href={lessonHref(item.id, list)}
                        className="line-clamp-3 font-semibold wrap-anywhere hover:underline"
                      >
                        <bdi>{item.title}</bdi>
                      </Link>
                      {canEdit ? (
                        <button
                          type="button"
                          onClick={() => setEditing(item)}
                          aria-label={tl('quickOf', { title: item.title })}
                          title={tl('quick')}
                          className="-my-2.5 hidden size-11 shrink-0 place-items-center rounded-full text-accent hover:bg-surface-2 lg:grid"
                        >
                          <Icon name="pencil" width={18} height={18} />
                        </button>
                      ) : null}
                    </div>
                    {item.playlists.length > 0 ? (
                      <p className="line-clamp-2 text-sm text-ink-2">
                        {item.playlists.map((p, i) => (
                          <span key={i}>
                            {i > 0 ? ' · ' : null}
                            <bdi>{p}</bdi>
                          </span>
                        ))}
                      </p>
                    ) : null}
                    {item.media && item.media !== 'ready' ? (
                      <span className="text-sm">
                        <MediaBadge status={item.media} />
                      </span>
                    ) : null}
                  </div>
                  <div
                    className={`max-w-44 lg:order-none lg:col-start-auto lg:row-start-auto ${picking ? 'col-start-3' : 'col-start-2'} row-start-2`}
                  >
                    {canPublish ? (
                      <AccessMenu
                        title={item.title}
                        value={state}
                        busy={busy === item.id}
                        canShow={item.media === null || item.media === 'ready'}
                        onChange={(to) => void change(item, to, state)}
                      />
                    ) : (
                      <span className="text-sm text-ink-2">{ta(`${state}.label`)}</span>
                    )}
                  </div>
                  <span className="hidden text-sm text-ink-2 tabular-nums lg:block">
                    {item.added}
                  </span>
                  <div
                    className={`lg:col-start-auto lg:row-start-auto ${picking ? 'col-start-4' : 'col-start-3'} row-start-1`}
                  >
                    <Popover
                      label={tl('moreOf', { title: item.title })}
                      trigger={<Icon name="more" />}
                      className="grid size-11 place-items-center rounded-full hover:bg-surface-2"
                    >
                      {(close) => (
                        <>
                          {canEdit ? (
                            <button
                              type="button"
                              className={POPOVER_ITEM}
                              onClick={() => {
                                close();
                                setEditing(item);
                              }}
                            >
                              {tl('quick')}
                            </button>
                          ) : null}
                          <Link href={lessonHref(item.id, list)} className={POPOVER_ITEM}>
                            {tl('open')}
                          </Link>
                          {state === 'published' ? (
                            <>
                              <Link href={`/l/${item.slug}`} className={POPOVER_ITEM}>
                                {tl('onSite')}
                              </Link>
                              <button
                                type="button"
                                className={POPOVER_ITEM}
                                onClick={() => {
                                  close();
                                  void copy(item);
                                }}
                              >
                                {tl('copy')}
                              </button>
                            </>
                          ) : null}
                          {item.canTrash ? (
                            <button
                              type="button"
                              className={`${POPOVER_ITEM} text-danger`}
                              onClick={() => {
                                close();
                                void trash(item);
                              }}
                            >
                              {tl('trash')}
                            </button>
                          ) : null}
                        </>
                      )}
                    </Popover>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {chosen.length > 0 ? (
        <section
          aria-label={t('selected', { count: chosen.length })}
          className="sticky bottom-24 z-20 flex flex-col gap-2 rounded-2xl border border-accent bg-surface p-3 shadow-lg lg:bottom-6 lg:flex-row lg:flex-wrap lg:items-center"
        >
          <p className="font-semibold">{t('selected', { count: chosen.length })}</p>
          <label htmlFor={into} className="sr-only">
            {tl('addTo')}
          </label>
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void addTo(String(new FormData(e.currentTarget).get('into') ?? ''));
            }}
          >
            <select
              id={into}
              name="into"
              required
              defaultValue=""
              className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-3"
            >
              <option value="" disabled>
                {tl('addTo')}
              </option>
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="min-h-12 shrink-0 rounded-2xl border border-line px-4 font-semibold"
            >
              {tl('addToGo')}
            </button>
          </form>
          {canPublish ? (
            <div className="flex flex-wrap gap-2 [&_button]:px-3.5">
              {ACTIONS.map((action) => (
                <ConfirmButton
                  key={action}
                  danger={action === 'trash'}
                  label={t(`${action}.label`)}
                  question={t(`${action}.question`, { count: chosen.length })}
                  yes={t(`${action}.yes`)}
                  run={() =>
                    postJson('/api/studio/lessons/bulk', {
                      action,
                      lessons: chosen.map((i) =>
                        action === 'publish' ? { id: i.id, seen: i.seen } : i.id,
                      ),
                    })
                  }
                  onDone={(data) => {
                    const changed = Array.isArray(data.changed) ? data.changed.length : 0;
                    const failed = Array.isArray(data.failed) ? data.failed.length - changed : 0;
                    setPicked(new Set());
                    setResult(
                      [
                        t(`${action}.done`, { count: Number(data.done) }),
                        changed > 0 ? t('changed', { count: changed }) : '',
                        failed > 0 ? t('failed', { count: failed }) : '',
                      ].join(' '),
                    );
                    router.refresh();
                  }}
                />
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <p
        ref={resultRef}
        role="status"
        tabIndex={-1}
        className="text-ink-2 outline-none empty:sr-only"
      >
        {result}
      </p>
      <Modal open={editing !== null} title={tl('quickTitle')} onClose={() => setEditing(null)}>
        {editing ? (
          <LessonEditForm
            key={editing.id}
            id={editing.id}
            title={editing.text.title}
            description={editing.text.description}
            live={stateOf(editing) === 'published'}
            onSaved={() => {
              setEditing(null);
              show(tl('saved'));
            }}
          />
        ) : null}
      </Modal>
      <Toast toast={toast} raised={chosen.length > 0} onHide={hide} />
    </div>
  );
}

/**
 * «Опубликовать всё готовое» на экране «Сегодня»: с числом и вопросом. Стоит на
 * странице и когда публиковать нечего: иначе сообщение о готовом пропадало бы сразу.
 */
export function PublishReady({ count, seen }: { count: number; seen: string }) {
  const t = useTranslations('cabinet.bulk.ready');
  const router = useRouter();
  const [done, setDone] = useState<{ text: string; count: number } | null>(null);
  const doneRef = useFocusAfter<HTMLParagraphElement>(done);
  return (
    <div className="flex flex-col gap-2 has-[p:only-child:empty]:sr-only">
      {count < 2 || done?.count === count ? null : (
        <ConfirmButton
          key={count}
          label={t('label', { count })}
          question={t('question', { count })}
          yes={t('yes')}
          run={async () => {
            const r = await postJson('/api/studio/lessons/bulk', {
              action: 'publish_ready',
              seen,
            });
            if (!r.ok && r.error === 'count_changed') router.refresh();
            return r;
          }}
          onDone={(data) => {
            setDone({ text: t('done', { count: Number(data.done) }), count });
            router.refresh();
          }}
        />
      )}
      <p
        ref={doneRef}
        role="status"
        tabIndex={-1}
        className="text-ink-2 outline-none empty:sr-only"
      >
        {done?.text}
      </p>
    </div>
  );
}
