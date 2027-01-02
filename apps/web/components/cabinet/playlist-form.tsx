'use client';

import { useTranslations } from 'next-intl';
import { hasVisible } from '@it/shared';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Field } from '@/components/auth/ui';
import { FailureNote, type WizardFailure } from '@/components/studio/wizard-notes';
import { newKey } from '@/lib/request-key';
import { PRIMARY, SECONDARY } from './parts';
import { useActionError } from './use-action-error';

/** Свой плейлист: название и что в нём будет. Дальше сразу ведём к первому уроку. */
export function PlaylistForm({ canPublish }: { canPublish: boolean }) {
  const t = useTranslations('cabinet.playlist');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'playlist' | 'audio_series'>('playlist');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WizardFailure | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  // повтор после обрыва связи не создаст второй плейлист (ADR 0022)
  const key = useRef<string>(null);
  const [created, setCreated] = useState<{
    id: string;
    title: string;
    kind: 'playlist' | 'audio_series';
  } | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (created) doneRef.current?.focus();
  }, [created]);

  const errorText = useActionError();
  const fail = (text: string, more: Partial<WizardFailure> = {}) =>
    setError((e) => ({ text, seq: (e?.seq ?? 0) + 1, ...more }));
  async function create() {
    if (busy) return;
    if (!hasVisible(title)) {
      setError(null);
      setTitleError(t('titleRequired'));
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    key.current ??= newKey();
    const send = () => postJson('/api/studio/collections', { title, kind, key: key.current });
    let r = await send();
    if (!r.ok && r.error === 'key_taken') {
      key.current = newKey();
      r = await send();
    }
    setBusy(false);
    if (r.ok) setCreated({ id: String(r.data.id), title: title.trim(), kind });
    else if (r.error === 'already_saved') {
      fail(t('alreadyCreated'), {
        saved: `/studio/playlists/${String(r.data?.id)}`,
        separate: true,
      });
    } else fail(errorText(r.error, t('error')));
  }

  if (created) {
    return (
      <div className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5">
        <h2 ref={doneRef} tabIndex={-1} className="font-serif text-xl font-bold outline-none">
          {t('done', { title: created.title })}
        </h2>
        <p className="text-ink-2">{t(canPublish ? 'doneHint' : 'doneHintHelper')}</p>
        <Link href={`/studio/add?collection=${created.id}`} className={PRIMARY}>
          {t(created.kind === 'playlist' ? 'addVideo' : 'addAudio')}
        </Link>
        <Link href="/studio/playlists" className={SECONDARY}>
          {t('all')}
        </Link>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void create();
      }}
      noValidate
      className="flex flex-col gap-5"
    >
      <Field
        ref={titleRef}
        label={t('name')}
        hint={t('nameHint')}
        error={titleError}
        value={title}
        maxLength={300}
        required
        readOnly={busy}
        onChange={(e) => {
          setTitle(e.target.value);
          setTitleError(null);
        }}
      />
      {/* пока плейлист создаётся, выбор не меняется: сохранится то, что отправили */}
      <fieldset disabled={busy} className="flex flex-col gap-3">
        <legend className="mb-3 font-semibold">{t('kind')}</legend>
        {(['playlist', 'audio_series'] as const).map((k) => (
          <label
            key={k}
            className="flex min-h-16 cursor-pointer items-center gap-4 rounded-2xl border border-line bg-surface p-4 has-checked:border-accent"
          >
            <input
              type="radio"
              name="kind"
              checked={kind === k}
              onChange={() => setKind(k)}
              className="size-5 accent-accent"
            />
            <span className="flex flex-col">
              <span className="font-semibold">{t(`${k}.title`)}</span>
              <span className="text-sm text-ink-2">{t(`${k}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {error ? (
        <FailureNote
          failure={error}
          onSeparate={() => {
            key.current = null;
            void create();
          }}
        />
      ) : null}
      <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
        {busy ? t('creating') : t('create')}
      </button>
    </form>
  );
}
