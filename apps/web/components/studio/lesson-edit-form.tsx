'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { hasVisible } from '@it/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';
import { Cover } from '@/components/cover';
import { Icon } from '@/components/icons';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { dropDraft, readDraft, tabStorage, writeDraft } from '@/lib/draft-store';

// Пока идёт запрос, кнопка остаётся в фокусе (aria-disabled, а не disabled):
// иначе фокус уходит в начало страницы, а диктор молчит.
const primary =
  'min-h-12 self-start rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent disabled:opacity-70 aria-disabled:opacity-70';
const secondary =
  'min-h-12 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold text-ink disabled:opacity-70 aria-disabled:opacity-70';

export function useEditErrors() {
  const t = useTranslations('studio.edit');
  return (code: string, extra?: Record<string, unknown>) => {
    if (code === 'bad_player') {
      const reason = typeof extra?.reason === 'string' ? extra.reason : '';
      return t.has(`playerErrors.${reason}`) ? t(`playerErrors.${reason}`) : t('errors.generic');
    }
    if (code === 'player_in_use') {
      const lesson = extra?.lesson as { title?: string } | undefined;
      return t('errors.player_in_use', { title: lesson?.title ?? '' });
    }
    return t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
  };
}

type Text = { title: string; description: string };

/** Название и описание урока или плейлиста на основном языке сайта. */
export function LessonEditForm({
  id,
  of = 'lesson',
  title,
  description,
  live,
  onSaved,
}: {
  id: string;
  /** Та же форма правит название и описание плейлиста. */
  of?: 'lesson' | 'playlist';
  title: string;
  description: string;
  /** Урок опубликован: изменения сразу увидят слушатели. */
  live: boolean;
  /** Сохранено всё: окно быстрой правки закрывается. */
  onSaved?: () => void;
}) {
  const t = useTranslations('studio.edit');
  const router = useRouter();
  const ids = useId();
  const errorText = useEditErrors();
  const draftKey = `${of}:${id}`;
  const [value, setValue] = useState({ title, description });
  /** Что было на сайте, когда начали правку: сервер не даст затереть чужое. */
  const [base, setBase] = useState({ title, description });
  const [restored, setRestored] = useState(false);
  /** Текст, который успел сохранить кто-то другой. */
  const [theirs, setTheirs] = useState<Text | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  /** Сохранено то, что отправили, но после этого дописали ещё. */
  const [partly, setPartly] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const titleMissing = !hasVisible(value.title);
  const dirty = value.title !== base.title || value.description !== base.description;
  useLeaveGuard(dirty);

  // несохранённый текст с прошлого раза; на сервере его нет, поэтому после загрузки
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const draft = readDraft(tabStorage, draftKey, { title, description });
    if (!draft) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- черновик есть только в браузере
    setValue(draft.value);
    setBase(draft.base);
    setRestored(true);
  }, [draftKey, title, description]);

  /** Последнее набранное: дописали, пока шло сохранение, — это ещё не сохранено. */
  const typed = useRef<Text | null>(null);

  function edit(patch: Partial<Text>) {
    const next = { ...value, ...patch };
    typed.current = next;
    setValue(next);
    writeDraft(tabStorage, draftKey, { value: next, base });
    setSaved(false);
  }

  function take(text: Text) {
    setValue(text);
    setBase(text);
    setTheirs(null);
    setRestored(false);
    setError(null);
    dropDraft(tabStorage, draftKey);
  }

  /** Конфликт, «Сохранить мой текст»: моё — только то, что я менял, остальное — чужое. */
  function keepMine(current: Text) {
    const mine = {
      title: value.title === base.title ? current.title : value.title,
      description: value.description === base.description ? current.description : value.description,
    };
    setValue(mine);
    void save(null, current, mine);
  }

  async function save(event: FormEvent | null, over = base, sent = value) {
    event?.preventDefault();
    if (busy) return;
    if (titleMissing) {
      setError(t('errors.title_required'));
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    setPartly(false);
    setTheirs(null);
    typed.current = null;
    const r = await postJson(
      `/api/studio/${of === 'lesson' ? 'lessons' : 'collections'}/${id}`,
      { ...sent, base: over },
      'PATCH',
    );
    setBusy(false);
    if (!r.ok) {
      const current = r.data?.current as Text | undefined;
      if (r.error === 'changed_elsewhere' && current) {
        setTheirs(current);
        return;
      }
      setError(errorText(r.error, r.data));
      return;
    }
    setRestored(false);
    setBase(sent);
    const more = typed.current as Text | null;
    if (more && (more.title !== sent.title || more.description !== sent.description)) {
      // «Сохранено» было бы неправдой: дописанное остаётся в поле и в черновике
      setPartly(true);
      writeDraft(tabStorage, draftKey, { value: more, base: sent });
    } else {
      setSaved(true);
      dropDraft(tabStorage, draftKey);
      onSaved?.();
    }
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4" noValidate>
      {restored ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-4">
          <p role="status">{t('restored')}</p>
          <button
            type="button"
            onClick={() => take({ title, description })}
            className="min-h-11 self-start text-accent underline underline-offset-4"
          >
            {t('discard')}
          </button>
        </div>
      ) : null}
      {live ? (
        <p className="text-sm text-ink-2">{t(of === 'lesson' ? 'liveNote' : 'liveNotePlaylist')}</p>
      ) : null}
      <Field
        ref={titleRef}
        label={t('title')}
        name="title"
        required
        maxLength={300}
        dir="auto"
        value={value.title}
        error={error && titleMissing ? error : null}
        onChange={(e) => {
          edit({ title: e.target.value });
        }}
      />
      <div className="flex flex-col gap-2">
        <label htmlFor={`${ids}-description`} className="font-semibold">
          {t('description')}
        </label>
        <textarea
          id={`${ids}-description`}
          name="description"
          rows={5}
          maxLength={5000}
          dir="auto"
          aria-describedby={`${ids}-description-hint`}
          value={value.description}
          onChange={(e) => {
            edit({ description: e.target.value });
          }}
          className="rounded-xl border border-field bg-surface px-4 py-3 text-ink"
        />
        <p id={`${ids}-description-hint`} className="text-sm text-ink-2">
          {t(of === 'lesson' ? 'descriptionHint' : 'descriptionHintPlaylist')}
        </p>
      </div>
      {error && !titleMissing ? <Notice kind="error">{error}</Notice> : null}
      {theirs ? (
        <div role="alert" className="flex flex-col gap-3 rounded-2xl border border-danger p-4">
          <p className="font-semibold text-danger">
            {t(of === 'lesson' ? 'conflict.title' : 'conflict.titlePlaylist')}
          </p>
          <p>{t('conflict.hint')}</p>
          <blockquote className="flex flex-col gap-1 rounded-xl bg-surface-2 p-3 text-sm">
            <span className="font-semibold wrap-anywhere">{theirs.title}</span>
            <span className="wrap-anywhere whitespace-pre-line">
              {theirs.description || t('conflict.noDescription')}
            </span>
          </blockquote>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => take(theirs)}>
              {t('conflict.takeTheirs')}
            </button>
            <button type="button" className={secondary} onClick={() => keepMine(theirs)}>
              {t('conflict.keepMine')}
            </button>
          </div>
        </div>
      ) : null}
      {saved ? <Notice kind="success">{t('saved')}</Notice> : null}
      {partly && dirty ? <Notice kind="error">{t('partly')}</Notice> : null}
      <p role="status" className="sr-only">
        {busy ? t('saving') : ''}
      </p>
      <button type="submit" className={primary} aria-disabled={busy || undefined}>
        {busy ? t('saving') : t('save')}
      </button>
    </form>
  );
}

/**
 * Плеер VK Видео или Rutube у урока из YouTube: слушатели видят его вместо
 * YouTube. Ролик проверяет сервер (есть ли, можно ли встраивать, не занят ли).
 */
export function PlayerForm({
  id,
  current,
  title,
  vertical,
  audio = false,
}: {
  id: string;
  /** Аудиоурок: плеер добавляет ему видео, а не заменяет YouTube. */
  audio?: boolean;
  current: { platform: string; src: string } | null;
  title: string;
  vertical: boolean;
}) {
  const t = useTranslations('studio.edit');
  const router = useRouter();
  const errorText = useEditErrors();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<{ text: string; lesson: string | null } | null>(null);
  /** Ошибка «Убрать плеер» — у своей кнопки, а не у поля ссылки. */
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [done, setDone] = useState<'saved' | 'removed' | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);

  async function send(player: string | null) {
    if (busy) return;
    setBusy(player === null ? 'remove' : 'save');
    setError(null);
    setRemoveError(null);
    setDone(null);
    const r = await postJson(`/api/studio/lessons/${id}`, { player }, 'PATCH');
    setBusy(null);
    if (!r.ok) {
      if (player === null) {
        setRemoveError(errorText(r.error, r.data));
        return;
      }
      const lesson = r.data?.lesson as { id?: string } | undefined;
      setError({
        text: errorText(r.error, r.data),
        lesson: r.error === 'player_in_use' && typeof lesson?.id === 'string' ? lesson.id : null,
      });
      fieldRef.current?.focus();
      return;
    }
    setLink('');
    setDone(player === null ? 'removed' : 'saved');
    // кнопка «Убрать плеер» исчезнет вместе с плеером: фокус — в поле ссылки
    if (player === null) fieldRef.current?.focus();
    router.refresh();
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !link.trim()) return;
    void send(link.trim());
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-2">{t(audio ? 'videoHint' : 'playerHint')}</p>
      {current ? (
        <div className="flex flex-col gap-3">
          <p>{t(audio ? 'videoCurrent' : 'playerCurrent', { platform: current.platform })}</p>
          <EmbedPreview
            src={current.src}
            platform={current.platform}
            title={title}
            vertical={vertical}
          />
          <button
            type="button"
            onClick={() => void send(null)}
            className={secondary}
            aria-disabled={busy !== null || undefined}
          >
            {busy === 'remove' ? t('saving') : t(audio ? 'videoRemove' : 'playerRemove')}
          </button>
          {removeError ? <Notice kind="error">{removeError}</Notice> : null}
        </div>
      ) : (
        <p>{t(audio ? 'videoNone' : 'playerNone')}</p>
      )}
      <form onSubmit={save} className="flex flex-col gap-3" noValidate>
        <Field
          ref={fieldRef}
          label={t('playerLabel')}
          name="player"
          type="url"
          inputMode="url"
          autoComplete="off"
          dir="ltr"
          maxLength={2000}
          value={link}
          error={error?.text ?? null}
          onChange={(e) => {
            setLink(e.target.value);
            setError(null);
          }}
        />
        {error?.lesson ? (
          <Link
            href={`/studio/l/${error.lesson}`}
            className="inline-flex min-h-11 items-center self-start text-sm text-accent underline underline-offset-4"
          >
            {t('openLesson')}
          </Link>
        ) : null}
        {done ? (
          <Notice kind="success">
            {t(
              done === 'saved'
                ? audio
                  ? 'videoSaved'
                  : 'playerSaved'
                : audio
                  ? 'videoRemoved'
                  : 'playerRemoved',
            )}
          </Notice>
        ) : null}
        <p role="status" className="sr-only">
          {busy ? t('saving') : ''}
        </p>
        {/* без disabled: после сохранения поле пустеет, а фокус остаётся на кнопке */}
        <button
          type="submit"
          className={primary}
          aria-disabled={busy !== null || !link.trim() || undefined}
        >
          {busy === 'save' ? t('saving') : t(audio ? 'videoSave' : 'playerSave')}
        </button>
      </form>
    </div>
  );
}

/** Плеер VK или Rutube для проверки в кабинете: грузится только по нажатию. */
export function EmbedPreview({
  src,
  platform,
  title,
  vertical,
  cover,
}: {
  src: string;
  platform: string;
  title: string;
  vertical: boolean;
  /** Обложка урока: плеер открывается нажатием на неё. */
  cover?: string | null;
}) {
  const t = useTranslations('studio.edit');
  const [open, setOpen] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // кнопка «Показать плеер» исчезает: фокус — на сам плеер, а не в начало страницы
  useEffect(() => {
    if (open) frameRef.current?.focus();
  }, [open]);
  const frame = vertical
    ? `mx-auto aspect-[9/16] w-full ${cover === undefined ? 'max-w-sm' : 'max-w-56'}`
    : 'aspect-video w-full';
  if (!open) {
    return (
      <div className="flex flex-col gap-1">
        {cover === undefined ? (
          <button type="button" onClick={() => setOpen(true)} className={secondary}>
            {t('showPlayer')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={t('showPlayer')}
            className={`relative block rounded-2xl ${frame}`}
          >
            <Cover key={cover} src={cover} vertical={vertical} />
            <span className="absolute inset-0 m-auto grid size-14 place-items-center rounded-full bg-black/70 text-white">
              <Icon name="play" width={28} height={28} />
            </span>
          </button>
        )}
        <p className="text-sm text-ink-2">{t('showPlayerHint', { platform })}</p>
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      src={src}
      title={`${t('previewTitle')}: ${title}`}
      className={`${frame} rounded-2xl border-0 bg-surface-2`}
      allow="encrypted-media; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}
