'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import Link from '@/components/link';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { ActionNote, useActionNote } from '@/components/cabinet/action-note';
import { ConfirmButton } from '@/components/cabinet/confirm-button';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { calendarDay } from '@/lib/activity-form';

type Status = 'draft' | 'open' | 'closed';

/**
 * Что можно сделать с опросом. Помощник правит и удаляет черновик; публикует,
 * завершает, открывает снова, меняет срок и удаляет опубликованный — teacher и
 * editor. Снять с публикации можно, только пока никто не голосовал. Публикуется
 * та версия, которую видно на странице (version): если опрос за это время
 * поправили, сервер откажет, а страница покажет свежую.
 */
export function PollActions({
  id,
  status,
  version,
  voters,
  canPublish,
  moduleOn,
  closesOn,
  today,
  lastDate,
  locale,
}: {
  id: string;
  status: Status;
  version: string;
  voters: number;
  canPublish: boolean;
  /** Опросы включены на сайте: иначе после публикации их не увидят. */
  moduleOn: boolean;
  closesOn: string | null;
  today: string;
  lastDate: string;
  locale: string;
}) {
  const t = useTranslations('cabinet.polls');
  const router = useRouter();
  const { note, done } = useActionNote();
  const url = `/api/studio/polls/${id}`;
  const errorText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null);
  const remove = (
    <ConfirmButton
      danger
      label={t('delete')}
      question={voters > 0 ? t('deleteQuestion', { count: voters }) : t('deleteDraftQuestion')}
      yes={t('deleteYes')}
      run={() => postJson(url, {}, 'DELETE')}
      onDone={() => {
        router.push('/studio/polls');
        router.refresh();
      }}
      errorText={errorText}
    />
  );

  let body;
  if (status === 'draft') {
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-3">
          {canPublish ? (
            <ConfirmButton
              primary
              label={t('publish')}
              question={t('publishQuestion')}
              yes={t('publish')}
              run={async () => {
                const r = await postJson(url, { action: 'publish', seen: version });
                // пока смотрели, опрос поправили: показываем свежий, публикуют его
                if (!r.ok && r.error === 'changed') router.refresh();
                return r;
              }}
              onDone={() => done(t(moduleOn ? 'savedPublished' : 'savedPublishedHidden'))}
              errorText={errorText}
            />
          ) : null}
          <Link href={`/studio/polls/${id}/edit`} className={`${SECONDARY} self-start`}>
            {t('edit')}
          </Link>
        </div>
        {canPublish ? null : <p className="text-ink-2">{t('helperHint')}</p>}
        {remove}
      </div>
    );
  } else if (!canPublish) {
    body = <p className="text-ink-2">{t('publishedHelperHint')}</p>;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        {status === 'open' ? (
          <ConfirmButton
            primary
            label={t('close')}
            question={t('closeQuestion')}
            yes={t('closeYes')}
            run={() => postJson(url, { action: 'close' })}
            onDone={() => done(t('savedClosed'))}
            errorText={errorText}
          />
        ) : null}
        <DeadlineForm
          key={`${status}:${closesOn ?? ''}`}
          url={url}
          reopen={status === 'closed'}
          closesOn={status === 'open' ? closesOn : null}
          today={today}
          lastDate={lastDate}
          onSaved={(date) => {
            const until = date ? t('untilDay', { date: calendarDay(date, locale) }) : null;
            done(
              status === 'closed'
                ? t('savedReopened', { until: until ?? t('noDeadline') })
                : t('savedDeadline', { until: until ?? t('noDeadline') }),
            );
          }}
        />
        {voters === 0 ? (
          <ConfirmButton
            label={t('unpublish')}
            question={t('unpublishQuestion')}
            yes={t('unpublishYes')}
            run={() => postJson(url, { action: 'unpublish' })}
            onDone={() => done(t('savedUnpublished'))}
            errorText={errorText}
          />
        ) : (
          <p className="text-sm text-ink-2">{t('unpublishHasVotes')}</p>
        )}
        {remove}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ActionNote note={note} />
      {body}
    </div>
  );
}

/** Срок открытого опроса или новый срок, если открыть завершённый снова. */
function DeadlineForm({
  url,
  reopen,
  closesOn,
  today,
  lastDate,
  onSaved,
}: {
  url: string;
  reopen: boolean;
  closesOn: string | null;
  today: string;
  lastDate: string;
  /** Новый последний день (ГГГГ-ММ-ДД) или null — без срока. */
  onSaved: (date: string | null) => void;
}) {
  const t = useTranslations('cabinet.polls');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(closesOn ?? '');
  // «До даты» выбрано, а сама дата может быть ещё пустой
  const [dated, setDated] = useState(closesOn !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; seq: number } | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFieldSetElement>(null);

  function show() {
    setOpen(true);
    // фокус — на выбранный вариант срока: его можно сразу поменять стрелками
    requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>(':checked')?.focus());
  }

  function hide() {
    setOpen(false);
    setError(null);
    setDate(closesOn ?? '');
    setDated(closesOn !== null);
    requestAnimationFrame(() => toggle.current?.focus());
  }

  if (!open) {
    return (
      <button ref={toggle} type="button" onClick={show} className={`${SECONDARY} self-start`}>
        {reopen ? t('reopen') : t('changeDeadline')}
      </button>
    );
  }

  async function save() {
    if (busy) return;
    const wrong =
      dated && date === ''
        ? 'bad_date'
        : dated && (date < today || date > lastDate)
          ? 'range'
          : null;
    if (wrong) {
      setError((e) => ({ text: t(`errors.closesOn.${wrong}`), seq: (e?.seq ?? 0) + 1 }));
      document.getElementById(`${id}-date`)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    const r = await postJson(url, { action: 'reopen', closesOn: date || null, open: !reopen });
    setBusy(false);
    if (r.ok) {
      setOpen(false);
      onSaved(date || null);
      return;
    }
    const reason = r.error === 'invalid' ? String(r.data?.reason ?? '') : '';
    const key = reason
      ? `errors.closesOn.${reason}`
      : `errors.${r.error === 'changed' ? 'changedState' : r.error}`;
    setError((e) => ({
      text: t.has(key) ? t(key) : t('errors.generic'),
      seq: (e?.seq ?? 0) + 1,
    }));
  }

  return (
    <fieldset
      ref={form}
      className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
    >
      <legend className="sr-only">{reopen ? t('reopen') : t('changeDeadline')}</legend>
      <p className="font-semibold">{reopen ? t('reopenQuestion') : t('changeDeadline')}</p>
      <label className="flex min-h-12 items-center gap-3">
        <input
          type="radio"
          name={`${id}-deadline`}
          checked={!dated}
          onChange={() => {
            setDated(false);
            setDate('');
          }}
          className="size-5 accent-accent"
        />
        {t('noDeadline')}
      </label>
      <label className="flex min-h-12 items-center gap-3">
        <input
          type="radio"
          name={`${id}-deadline`}
          checked={dated}
          onChange={() => {
            setDated(true);
            setDate(date || today);
          }}
          className="size-5 accent-accent"
        />
        {t('untilDate')}
      </label>
      {dated ? (
        <div className="flex flex-col gap-2 ps-8">
          <label htmlFor={`${id}-date`} className="text-sm font-semibold">
            {t('lastDay')}
          </label>
          <input
            id={`${id}-date`}
            type="date"
            min={today}
            max={lastDate}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="min-h-12 self-start rounded-xl border border-field bg-surface px-4 text-ink"
          />
        </div>
      ) : null}
      {error ? (
        <Notice key={error.seq} kind="error">
          {error.text}
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void save()}
          aria-disabled={busy || undefined}
          className={PRIMARY}
        >
          {busy ? t('saving') : reopen ? t('reopenYes') : t('saveDeadline')}
        </button>
        <button type="button" onClick={hide} className={SECONDARY}>
          {t('cancel')}
        </button>
      </div>
    </fieldset>
  );
}
