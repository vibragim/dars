'use client';

import { hasVisible } from '@it/shared';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { postJson, type ApiResult } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';
import { ACCESS } from '@/components/cabinet/access-menu';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { useActionError } from '@/components/cabinet/use-action-error';
import { Cover } from '@/components/cover';
import Link from '@/components/link';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { copyLink } from '@/lib/copy-link';
import { makeCover } from '@/lib/cover-image';
import { dropDraft, readDraft, tabStorage, writeDraft } from '@/lib/draft-store';
import { adoptFresh, playlistChanges, sameForm, type LessonForm } from '@/lib/lesson-form';
import { noteStudioResponse } from '@/lib/session-ended';
import { useEditErrors } from './lesson-edit-form';
import type { PlaylistChoice } from './playlist-options';

const CARD = 'flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4 lg:p-5';
type Text = { title: string; description: string };
type Picked = { blob: Blob; url: string } | 'remove';

async function sendCover(id: string, picked: Picked, seen: string): Promise<ApiResult> {
  const url = `/api/studio/lessons/${id}/cover?seen=${encodeURIComponent(seen)}`;
  if (picked === 'remove') return postJson(url, {}, 'DELETE');
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: picked.blob,
    });
    noteStudioResponse(url, response.status);
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return response.ok
      ? { ok: true, data }
      : { ok: false, status: response.status, error: String(data.error ?? 'generic') };
  } catch {
    return { ok: false, status: 0, error: 'generic' };
  }
}

/**
 * Правка урока, как в Творческой студии: название, описание, обложка, плейлисты
 * и доступ на одном экране, и одна кнопка «Сохранить» на всё. Сохраняем по шагам;
 * если один не прошёл, остальное остаётся на экране, и «Сохранить» продолжит.
 */
export function LessonEditor({
  id,
  slug,
  saved,
  seen,
  playlists,
  canEdit,
  canPublish,
  canShow,
  showHint,
  cover,
  siteCover,
  canCover,
  preview,
  children,
}: {
  id: string;
  slug: string;
  /** Что сохранено сейчас. */
  saved: LessonForm;
  /** Версия урока на экране: показать можно только её (ADR 0025). */
  seen: string;
  playlists: PlaylistChoice[];
  /** Опубликованное меняет только преподаватель. */
  canEdit: boolean;
  canPublish: boolean;
  /** Есть что показать или послушать. */
  canShow: boolean;
  /** Что проверить перед показом. */
  showHint: string;
  /** Своя обложка урока. */
  cover: string | null;
  /** Картинка с площадки: её видно, пока нет своей. */
  siteCover: string | null;
  canCover: boolean;
  preview: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('cabinet.lessonForm');
  const te = useTranslations('studio.edit');
  const ta = useTranslations('cabinet.access');
  const tc = useTranslations('cabinet.cover');
  const textError = useEditErrors();
  const actionError = useActionError();
  const router = useRouter();
  const ids = useId();
  const draftKey = `lesson-page:${id}`;
  const [value, setValue] = useState(saved);
  const [base, setBase] = useState(saved);
  const [version, setVersion] = useState<string | null>(seen);
  const [fresh, setFresh] = useState({ saved, seen });
  const [picked, setPicked] = useState<Picked | null>(null);
  const [restored, setRestored] = useState(false);
  const [theirs, setTheirs] = useState<Text | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const untitled = !hasVisible(value.title);
  const dirty = picked !== null || !sameForm(value, base);
  useLeaveGuard(dirty);

  // страница обновилась: изменённое здесь остаётся, остальное берём новое
  if (!busy && (fresh.seen !== seen || !sameForm(fresh.saved, saved))) {
    setFresh({ saved, seen });
    setVersion(seen);
    const next = adoptFresh(value, base, saved);
    setValue(next.value);
    setBase(next.base);
  }

  // несохранённый текст с прошлого раза; доступ из него не берём: показать урок
  // слушателям человек должен решить сейчас
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const draft = canEdit ? readDraft(tabStorage, draftKey, saved) : null;
    if (!draft || !Array.isArray(draft.value.playlists) || !Array.isArray(draft.base.playlists)) {
      return;
    }
    const known = new Set(playlists.map((p) => p.id));
    const only = (list: string[]) => list.filter((p) => known.has(p));
    const next = {
      value: { ...draft.value, playlists: only(draft.value.playlists), access: saved.access },
      base: { ...draft.base, playlists: only(draft.base.playlists), access: saved.access },
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- черновик есть только в браузере
    setValue(next.value);
    setBase(next.base);
    setRestored(true);
  }, [canEdit, draftKey, playlists, saved]);

  const url = picked && picked !== 'remove' ? picked.url : null;
  useEffect(() => (url ? () => URL.revokeObjectURL(url) : undefined), [url]);

  const remember = (next: LessonForm, from: LessonForm) =>
    writeDraft(tabStorage, draftKey, {
      value: { ...next, access: 'draft' },
      base: { ...from, access: 'draft' },
    });
  function edit(patch: Partial<LessonForm>) {
    if (busy) return;
    const next = { ...value, ...patch };
    setValue(next);
    remember(next, base);
    setNote('');
  }

  function cancel() {
    if (busy) return;
    setValue(saved);
    setBase(saved);
    setPicked(null);
    setRestored(false);
    setTheirs(null);
    setError(null);
    setCoverError(null);
    dropDraft(tabStorage, draftKey);
    setNote(t('cancelled'));
    noteRef.current?.focus();
  }

  async function chooseCover(file: File | undefined) {
    if (!file || busy) return;
    setCoverError(null);
    setNote('');
    const blob = await makeCover(file).catch(() => null);
    if (!blob) return setCoverError(tc('unreadable'));
    setPicked({ blob, url: URL.createObjectURL(blob) });
  }

  async function save(event: FormEvent | null, from = base, form = value) {
    event?.preventDefault();
    if (busy) return;
    if (canEdit && untitled) {
      setError(te('errors.title_required'));
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setTheirs(null);
    setNote('');
    let done = from;
    let now = version;
    const step = (over: Partial<LessonForm>) => {
      done = { ...done, ...over };
      setBase(done);
      remember(form, done);
    };
    const stop = (message: string | null) => {
      setBusy(false);
      setVersion(now);
      setError(message);
      if (done !== from) router.refresh();
    };
    const api = `/api/studio/lessons/${id}`;

    // скрываем сначала: правка не должна мелькнуть у слушателей
    if (form.access !== done.access && form.access !== 'published') {
      const r = await postJson(`${api}/unpublish`, { to: form.access });
      if (!r.ok) return stop(actionError(r.error));
      step({ access: form.access });
    }
    if (form.title !== done.title || form.description !== done.description) {
      const r = await postJson(
        api,
        {
          title: form.title,
          description: form.description,
          base: { title: done.title, description: done.description },
          seen: now ?? '',
        },
        'PATCH',
      );
      if (!r.ok) {
        const current = r.data?.current as Text | undefined;
        if (r.error !== 'changed_elsewhere' || !current) return stop(textError(r.error, r.data));
        stop(null);
        setTheirs(current);
        return;
      }
      now = typeof r.data.seen === 'string' ? r.data.seen : null;
      step({ title: form.title, description: form.description });
    }
    if (picked) {
      const r = await sendCover(id, picked, now ?? '');
      if (!r.ok) {
        const mine = r.error === 'publish_needs_teacher' || r.error === 'not_found';
        return stop(mine ? textError(r.error) : actionError(r.error));
      }
      now = typeof r.data.seen === 'string' ? r.data.seen : null;
      setPicked(null);
      router.refresh();
    }
    const { add, remove } = playlistChanges(done.playlists, form.playlists);
    for (const p of add) {
      const r = await postJson(`/api/studio/collections/${p}/items`, { lessons: [id] });
      if (!r.ok) return stop(actionError(r.error));
      step({ playlists: [...done.playlists, p].sort() });
    }
    for (const p of remove) {
      const r = await postJson(`/api/studio/collections/${p}/items`, { lesson: id }, 'DELETE');
      // урока там уже нет — этого и хотели
      if (!r.ok && r.error !== 'not_found') return stop(actionError(r.error));
      step({ playlists: done.playlists.filter((x) => x !== p) });
    }
    if (form.access === 'published' && done.access !== 'published') {
      const r = now ? await postJson(`${api}/publish`, { seen: now }) : null;
      if (!r?.ok) {
        const code = r?.error ?? 'changed';
        stop(actionError(code));
        if (code === 'changed') router.refresh();
        return;
      }
      step({ access: 'published' });
    }
    stop(null);
    setRestored(false);
    dropDraft(tabStorage, draftKey);
    setNote(t(form.access === 'published' ? 'savedLive' : 'saved'));
  }

  function takeTheirs(text: Text) {
    const next = { ...value, ...text };
    setValue(next);
    setBase({ ...base, ...text });
    remember(next, { ...base, ...text });
    setTheirs(null);
  }
  /** Моё — только то, что я менял, остальное — чужое. */
  function keepMine(text: Text) {
    const mine = {
      ...value,
      title: value.title === base.title ? text.title : value.title,
      description: value.description === base.description ? text.description : value.description,
    };
    setValue(mine);
    void save(null, { ...base, ...text }, mine);
  }

  const shownCover = picked === 'remove' ? siteCover : (url ?? cover ?? siteCover);
  const hasOwn = picked === null ? cover !== null : picked !== 'remove';
  const live = base.access === 'published';
  return (
    <div className="flex flex-col gap-4">
      <div className="sticky top-16 z-20 -mx-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-b-2xl border-b border-line bg-bg px-1 py-2">
        <p
          ref={noteRef}
          role="status"
          tabIndex={-1}
          className={`min-w-0 flex-1 text-sm outline-none ${dirty ? 'font-semibold' : 'text-ink-2'}`}
        >
          {busy ? te('saving') : dirty ? t('dirty') : note || t('clean')}
        </p>
        <div className="flex gap-2">
          {dirty ? (
            <button
              type="button"
              onClick={cancel}
              aria-disabled={busy || undefined}
              className={SECONDARY}
            >
              {t('cancel')}
            </button>
          ) : null}
          <button
            type="submit"
            form={`${ids}-form`}
            aria-disabled={busy || !dirty || undefined}
            className={PRIMARY}
          >
            {te('save')}
          </button>
        </div>
      </div>
      {error && !(untitled && canEdit) ? <Notice kind="error">{error}</Notice> : null}
      {theirs ? (
        <div role="alert" className="flex flex-col gap-3 rounded-2xl border border-danger p-4">
          <p className="font-semibold text-danger">{te('conflict.title')}</p>
          <p>{te('conflict.hint')}</p>
          <blockquote className="flex flex-col gap-1 rounded-xl bg-surface-2 p-3 text-sm">
            <span className="font-semibold wrap-anywhere">{theirs.title}</span>
            <span className="wrap-anywhere whitespace-pre-line">
              {theirs.description || te('conflict.noDescription')}
            </span>
          </blockquote>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={SECONDARY} onClick={() => takeTheirs(theirs)}>
              {te('conflict.takeTheirs')}
            </button>
            <button type="button" className={SECONDARY} onClick={() => keepMine(theirs)}>
              {te('conflict.keepMine')}
            </button>
          </div>
        </div>
      ) : null}
      {restored ? (
        <p role="status" className="rounded-2xl border border-line bg-surface-2 p-4">
          {t('restored')}
        </p>
      ) : null}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_1fr] lg:gap-x-6">
        <div className="flex min-w-0 flex-col gap-4 lg:col-start-2">{preview}</div>

        <form
          id={`${ids}-form`}
          noValidate
          onSubmit={(e) => {
            if (dirty) void save(e);
            else e.preventDefault();
          }}
          className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-span-2 lg:row-start-1"
        >
          <div className={CARD}>
            {canEdit ? null : <p className="text-ink-2">{te('teacherOnly')}</p>}
            {canEdit && live ? <p className="text-sm text-ink-2">{te('liveNote')}</p> : null}
            <Field
              ref={titleRef}
              label={te('title')}
              name="title"
              required
              maxLength={300}
              dir="auto"
              readOnly={!canEdit || busy}
              value={value.title}
              error={error && untitled && canEdit ? error : null}
              onChange={(e) => edit({ title: e.target.value })}
            />
            <div className="flex flex-col gap-2">
              <label htmlFor={`${ids}-description`} className="font-semibold">
                {te('description')}
              </label>
              <textarea
                id={`${ids}-description`}
                name="description"
                rows={7}
                maxLength={5000}
                dir="auto"
                readOnly={!canEdit || busy}
                aria-describedby={`${ids}-description-hint`}
                value={value.description}
                onChange={(e) => edit({ description: e.target.value })}
                className="rounded-xl border border-field bg-surface px-4 py-3 text-ink"
              />
              <p id={`${ids}-description-hint`} className="text-sm text-ink-2">
                {te('descriptionHint')}
              </p>
            </div>
          </div>

          <fieldset className={CARD}>
            <legend className="float-start mb-0 w-full font-semibold">{t('cover')}</legend>
            <div className="flex w-full flex-wrap items-center gap-4">
              <Cover key={shownCover} src={shownCover} className="w-44 shrink-0" />
              <div className="flex min-w-0 flex-1 basis-48 flex-col gap-2">
                <p id={`${ids}-cover-hint`} className="text-sm text-ink-2">
                  {t(hasOwn ? 'coverOwn' : siteCover ? 'coverSite' : 'coverNone')}
                </p>
                {canEdit && canCover ? (
                  <label
                    htmlFor={`${ids}-cover`}
                    className={`${SECONDARY} cursor-pointer self-start has-focus-visible:outline-3`}
                  >
                    {tc(hasOwn ? 'change' : 'choose')}
                    <input
                      id={`${ids}-cover`}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-describedby={`${ids}-cover-hint`}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        void chooseCover(file);
                      }}
                      className="sr-only"
                    />
                  </label>
                ) : null}
                {canEdit && hasOwn ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (busy) return;
                      setNote('');
                      setPicked(cover ? 'remove' : null);
                      document.getElementById(`${ids}-cover`)?.focus();
                    }}
                    className="min-h-11 self-start text-accent underline underline-offset-4"
                  >
                    {tc('remove')}
                  </button>
                ) : null}
              </div>
            </div>
            {coverError ? <Notice kind="error">{coverError}</Notice> : null}
          </fieldset>

          <fieldset className={CARD}>
            <legend className="float-start mb-0 w-full font-semibold">{t('playlists')}</legend>
            {playlists.length === 0 ? (
              <p className="text-ink-2">{t('noPlaylists')}</p>
            ) : (
              // границу видно всегда: понятно, что список прокручивается
              <div className="max-h-72 w-full overflow-y-auto rounded-xl border border-line px-3 py-2">
                {(['playlist', 'audio_series'] as const).map((kind) => {
                  const own = playlists.filter((p) => p.kind === kind);
                  return own.length === 0 ? null : (
                    <div key={kind} role="group" aria-labelledby={`${ids}-${kind}`}>
                      <p id={`${ids}-${kind}`} className="pt-1 text-sm text-ink-2">
                        {t(`kinds.${kind}`)}
                      </p>
                      {own.map((p) => (
                        <label
                          key={p.id}
                          className="flex min-h-11 cursor-pointer items-center gap-3 py-1"
                        >
                          <input
                            type="checkbox"
                            checked={value.playlists.includes(p.id)}
                            onChange={(e) =>
                              edit({
                                playlists: e.target.checked
                                  ? [...value.playlists, p.id].sort()
                                  : value.playlists.filter((x) => x !== p.id),
                              })
                            }
                            className="size-5 shrink-0 accent-accent"
                          />
                          <bdi className="min-w-0 wrap-anywhere">{p.title}</bdi>
                        </label>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>
        </form>

        <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2">
          <fieldset className={CARD}>
            <legend className="float-start mb-0 w-full font-semibold">{t('access')}</legend>
            {canPublish ? (
              <div className="flex w-full flex-col">
                {ACCESS.map((a) => {
                  const off = a === 'published' && !canShow && !live;
                  return (
                    <label
                      key={a}
                      className={`flex min-h-11 items-start gap-3 py-2 ${off ? 'opacity-70' : 'cursor-pointer'}`}
                    >
                      <input
                        type="radio"
                        name={`${ids}-access`}
                        checked={value.access === a}
                        disabled={off}
                        onChange={() => edit({ access: a })}
                        className="mt-0.5 size-5 shrink-0 accent-accent"
                      />
                      <span className="flex flex-col">
                        <span className="font-semibold">{ta(`${a}.label`)}</span>
                        <span className="text-sm text-ink-2">
                          {off ? ta('notReady') : ta(`${a}.hint`)}
                        </span>
                      </span>
                    </label>
                  );
                })}
                {value.access === 'published' && !live ? (
                  <p className="text-sm text-ink-2">{showHint}</p>
                ) : null}
              </div>
            ) : (
              <p className="text-ink-2">
                {ta(`${value.access}.label`)}. {live ? '' : t('waitTeacher')}
              </p>
            )}
          </fieldset>
          {live ? (
            <div className={CARD}>
              <h2 className="font-semibold">{t('link')}</h2>
              <Link
                href={`/l/${slug}`}
                className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
              >
                {t('openPublic')}
              </Link>
              <button
                type="button"
                className={`${SECONDARY} self-start`}
                onClick={async () =>
                  setNote(t((await copyLink(`/l/${slug}`)) ? 'copied' : 'notCopied'))
                }
              >
                {t('copy')}
              </button>
            </div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-4 lg:col-start-1 lg:row-start-3">{children}</div>
      </div>
    </div>
  );
}
