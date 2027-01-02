'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson, type ApiResult } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { ConfirmButton } from '@/components/cabinet/confirm-button';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';

type Topic = { id: string; title: string };
const INPUT = 'min-h-12 w-full min-w-0 rounded-xl border border-field bg-surface px-4 text-ink';

function useErrorText() {
  const t = useTranslations('cabinet.questions.topics');
  return (r: ApiResult & { ok: false }) =>
    t.has(`errors.${r.error}`) ? t(`errors.${r.error}`) : t('errors.generic');
}

/** Длина названия темы: столько же проверяет сервер. */
const TITLE_MAX = 60;

/** Одна тема: название, «Переименовать» на месте, «Удалить» с переспросом. */
function TopicRow({ topic, onDeleted }: { topic: Topic; onDeleted: (title: string) => void }) {
  const t = useTranslations('cabinet.questions.topics');
  const errorText = useErrorText();
  const router = useRouter();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(topic.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) field.current?.focus();
    else if (wasEditing.current) renameButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/studio/question-topics/${topic.id}`, { title }, 'PATCH');
    setBusy(false);
    if (!r.ok) {
      setError(errorText(r));
      return;
    }
    setEditing(false);
    router.refresh();
  }

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4">
      {editing ? (
        <form onSubmit={save} noValidate className="flex flex-col gap-3">
          <label htmlFor={`${id}-title`} className="font-semibold">
            {t('name')}
          </label>
          <input
            ref={field}
            id={`${id}-title`}
            value={title}
            maxLength={TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-hint`}
            className={INPUT}
          />
          <p id={`${id}-hint`} className="text-sm text-ink-2">
            {t('hint', { max: TITLE_MAX })}
          </p>
          {error ? <Notice kind="error">{error}</Notice> : null}
          <div className="flex flex-wrap gap-3">
            <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
              {busy ? t('saving') : t('save')}
            </button>
            <button
              type="button"
              onClick={() => {
                setTitle(topic.title);
                setError(null);
                setEditing(false);
              }}
              className={SECONDARY}
            >
              {t('cancel')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="font-semibold wrap-anywhere">
            <bdi>{topic.title}</bdi>
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              ref={renameButton}
              type="button"
              onClick={() => {
                // правка начинается с того, что сейчас на сайте
                setTitle(topic.title);
                setError(null);
                setEditing(true);
              }}
              className={SECONDARY}
            >
              {t('rename')}
            </button>
            <ConfirmButton
              label={t('delete')}
              question={t('deleteQuestion', { title: topic.title })}
              yes={t('deleteYes')}
              danger
              run={() => postJson(`/api/studio/question-topics/${topic.id}`, {}, 'DELETE')}
              onDone={() => {
                onDeleted(topic.title);
                router.refresh();
              }}
              errorText={(code) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null)}
            />
          </div>
        </>
      )}
    </li>
  );
}

/** Темы ответов: список и форма новой темы. */
export function TopicsEditor({ topics }: { topics: Topic[] }) {
  const t = useTranslations('cabinet.questions.topics');
  const errorText = useErrorText();
  const router = useRouter();
  const id = useId();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [focusNew, setFocusNew] = useState(0);
  const newField = useRef<HTMLInputElement>(null);
  // строки удалённой темы больше нет: фокус — на поле новой темы. В эффекте, а не
  // сразу: кнопка «Удалить» после подтверждения сначала возвращает фокус себе
  // (её эффект идёт раньше), а потом исчезает вместе со строкой
  useEffect(() => {
    if (focusNew > 0) newField.current?.focus();
  }, [focusNew]);

  function deleted(name: string) {
    setAnnounce(t('deleted', { title: name }));
    setFocusNew((n) => n + 1);
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson('/api/studio/question-topics', { title });
    setBusy(false);
    if (!r.ok) {
      setError(errorText(r));
      return;
    }
    setTitle('');
    setAnnounce(t('added', { title: title.trim() }));
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-5">
      <p role="status" className="sr-only">
        {announce}
      </p>
      {topics.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {topics.map((topic) => (
            // ключ — только id: после переименования строка та же, фокус остаётся в ней
            <TopicRow key={topic.id} topic={topic} onDeleted={deleted} />
          ))}
        </ul>
      )}
      <form onSubmit={add} noValidate className="flex flex-col gap-2">
        <label htmlFor={`${id}-new`} className="font-semibold">
          {t('name')}
        </label>
        <div className="flex flex-col items-start gap-2 sm:flex-row">
          <input
            ref={newField}
            id={`${id}-new`}
            value={title}
            maxLength={TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            className={INPUT}
          />
          <button type="submit" aria-disabled={busy || undefined} className={`${PRIMARY} shrink-0`}>
            {busy ? t('saving') : t('add')}
          </button>
        </div>
        <p id={`${id}-hint`} className="text-sm text-ink-2">
          {t('hint', { max: TITLE_MAX })}
        </p>
        {error ? (
          <div id={`${id}-error`}>
            <Notice kind="error">{error}</Notice>
          </div>
        ) : null}
      </form>
    </div>
  );
}
