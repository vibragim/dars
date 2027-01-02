'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { postJson } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';

// Как в форме правки урока: пока идёт запрос, кнопка остаётся в фокусе
// (aria-disabled, а не disabled), иначе фокус уходит в начало страницы.
const primary =
  'min-h-12 self-start rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent aria-disabled:opacity-70';
const secondary =
  'min-h-12 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold text-ink aria-disabled:opacity-70';

/**
 * Аудио урока в Telegram: ссылка на пост открытого канала (ADR 0016).
 * Слушатель увидит кнопку «Слушать в Telegram» на вкладке «Аудио».
 * У опубликованного урока ссылку меняет только преподаватель (проверяют
 * и сервер, и триггер БД) — помощнику форма не показывается.
 */
export function AudioLinkForm({
  id,
  current,
  canEdit,
  live,
  removable,
}: {
  id: string;
  current: string | null;
  canEdit: boolean;
  /** Урок опубликован: изменения сразу увидят слушатели. */
  live: boolean;
  /**
   * Ссылку можно убрать: у опубликованного урока без видео она — всё, что в нём
   * есть, и сервер не даст оставить его пустым (nothing_to_play).
   */
  removable: boolean;
}) {
  const t = useTranslations('studio.audio');
  const te = useTranslations('studio.edit');
  const router = useRouter();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Ошибка для живой области — только если фокус уже был в поле (Enter). */
  const [announce, setAnnounce] = useState<string | null>(null);
  /** Ошибка «Убрать ссылку» — у своей кнопки, а не у поля. */
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [done, setDone] = useState<'saved' | 'removed' | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);

  const errorText = (code: string) =>
    t.has(`errors.${code}`)
      ? t(`errors.${code}` as 'errors.bad_audio_link')
      : te.has(`errors.${code}`)
        ? te(`errors.${code}` as 'errors.generic')
        : te('errors.generic');

  async function send(audioLink: string | null) {
    if (busy) return;
    setBusy(audioLink === null ? 'remove' : 'save');
    setError(null);
    setAnnounce(null);
    setRemoveError(null);
    setDone(null);
    const r = await postJson(`/api/studio/lessons/${id}`, { audioLink }, 'PATCH');
    setBusy(null);
    if (!r.ok) {
      if (audioLink === null) {
        setRemoveError(errorText(r.error));
        return;
      }
      const text = errorText(r.error);
      if (document.activeElement === fieldRef.current) {
        // фокус уже в поле (сохраняли клавишей Enter): перехода нет — ошибку скажет живая область
        setError(text);
        setAnnounce(text);
      } else {
        // фокус переходит в поле, и диктор читает его подсказку: ошибка должна быть
        // в ней уже в этот момент, поэтому показываем её до перехода
        flushSync(() => setError(text));
        fieldRef.current?.focus();
      }
      return;
    }
    setLink('');
    setDone(audioLink === null ? 'removed' : 'saved');
    // кнопка «Убрать ссылку» исчезнет вместе со ссылкой: фокус — в поле
    if (audioLink === null) fieldRef.current?.focus();
    router.refresh();
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !link.trim()) return;
    void send(link.trim());
  }

  const currentLink = current ? (
    <a
      href={current}
      target="_blank"
      rel="noopener noreferrer"
      dir="ltr"
      className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4 break-all"
    >
      {current}
      <span className="sr-only"> {t('newTab')}</span>
    </a>
  ) : null;

  if (!canEdit) {
    return (
      <div className="flex flex-col gap-3">
        {current ? (
          <>
            <p>{t('current')}</p>
            {currentLink}
          </>
        ) : (
          <p>{t('none')}</p>
        )}
        <p className="text-ink-2">{te('teacherOnly')}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-2">{t('hint')}</p>
      {live ? <p className="text-sm text-ink-2">{te('liveNote')}</p> : null}
      {current ? (
        <div className="flex flex-col gap-3">
          <p>{t('current')}</p>
          {currentLink}
          {removable ? (
            <button
              type="button"
              onClick={() => void send(null)}
              className={secondary}
              aria-disabled={busy !== null || undefined}
            >
              {busy === 'remove' ? te('saving') : t('remove')}
            </button>
          ) : (
            <p className="text-sm text-ink-2">{t('keepOnly')}</p>
          )}
          {removeError ? <Notice kind="error">{removeError}</Notice> : null}
        </div>
      ) : (
        <p>{t('none')}</p>
      )}
      <form onSubmit={save} className="flex flex-col gap-3" noValidate>
        <Field
          ref={fieldRef}
          label={t(current ? 'labelReplace' : 'label')}
          hint={t('example')}
          name="audioLink"
          type="url"
          inputMode="url"
          autoComplete="off"
          dir="ltr"
          maxLength={2000}
          value={link}
          error={error}
          onChange={(e) => {
            setLink(e.target.value);
            setError(null);
            setAnnounce(null);
          }}
        />
        {done ? <Notice kind="success">{t(done)}</Notice> : null}
        <p role="status" className="sr-only">
          {busy ? te('saving') : (announce ?? '')}
        </p>
        {/* без disabled: после сохранения поле пустеет, а фокус остаётся на кнопке */}
        <button
          type="submit"
          className={primary}
          aria-disabled={busy !== null || !link.trim() || undefined}
        >
          {busy === 'save' ? te('saving') : t('save')}
        </button>
      </form>
    </div>
  );
}
