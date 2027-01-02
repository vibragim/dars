'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { cleanMultiline, textLength } from '@it/shared';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { PRIMARY } from '@/components/cabinet/styles';
import { DraftOffer, RestoredNote } from '@/components/studio/wizard-notes';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { dropDraft, readDraft, tabStorage, writeDraft } from '@/lib/draft-store';
import { ANSWER_MAX, QUESTION_MAX } from '@/lib/question-limits';
import { focusStateAfterRefresh } from './state-line';

type Visibility = 'public' | 'private';
type Topic = { id: string; title: string };
type Existing = {
  id: string;
  number: number | null;
  visibility: Visibility;
  questionText: string;
  body: string;
  topicId: string | null;
  /** Версия ответа, с которой открыли форму: чужую правку не затираем (ADR 0022). */
  version: string;
};

type Props =
  | { mode: 'create'; questionId: string; questionText: string; topics: Topic[] }
  | {
      mode: 'edit';
      questionId: string;
      /** Ответ дан только на этот вопрос: недописанный новый ответ можно предложить сюда. */
      own: boolean;
      answer: Existing;
      topics: Topic[];
    };

/** Поля формы; visibility '' — ещё не выбрали, кому ответ. */
type Fields = { visibility: Visibility | ''; questionText: string; body: string; topicId: string };
type ErrorField = 'visibility' | 'body' | 'question';

const FIELD = 'rounded-xl border border-field bg-surface p-4 text-ink placeholder:text-ink-2';
const same = (a: Fields, b: Fields) =>
  a.visibility === b.visibility &&
  a.topicId === b.topicId &&
  cleanMultiline(a.questionText) === cleanMultiline(b.questionText) &&
  cleanMultiline(a.body) === cleanMultiline(b.body);

/**
 * Ответ на вопрос: кто увидит (все или только автор), вопрос в том виде, в каком
 * его прочтут на сайте, сам ответ и тема. Тот же экран правит готовый ответ.
 *
 * Кому ответ, новый ответ не подсказывает: опубликовать по ошибке вопрос с
 * подробностями о человеке хуже, чем сделать лишний щелчок. Несохранённый текст
 * лежит в этой вкладке браузера (lib/draft-store) и вернётся, если уйти со
 * страницы и прийти снова.
 */
export function AnswerForm(props: Props) {
  const t = useTranslations('cabinet.questions.form');
  const router = useRouter();
  const id = useId();
  const newKey = `question-answer:${props.questionId}`;
  const draftKey = props.mode === 'create' ? newKey : `answer:${props.answer.id}`;
  const saved: Fields =
    props.mode === 'edit'
      ? {
          visibility: props.answer.visibility,
          questionText: props.answer.questionText,
          body: props.answer.body,
          topicId: props.answer.topicId ?? '',
        }
      : { visibility: '', questionText: props.questionText, body: '', topicId: '' };
  const [value, setValue] = useState<Fields>(saved);
  const [restored, setRestored] = useState(false);
  // несохранённый текст начат с другого состояния: вернуть его или нет, решает человек
  const [offer, setOffer] = useState<Fields | null>(null);
  const [reloading, setReloading] = useState(false);
  // после сохранения ждём новую версию ответа: со старой второе сохранение — «изменили»
  const [refreshing, startRefresh] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{
    field: ErrorField | null;
    text: string;
    reload?: boolean;
  } | null>(null);
  const [done, setDone] = useState(false);
  const firstChoice = useRef<HTMLInputElement>(null);
  const bodyField = useRef<HTMLTextAreaElement>(null);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const dirty = !same(value, saved);
  /** Последнее набранное: дописали, пока шло сохранение, — это ещё не сохранено. */
  const typed = useRef<Fields | null>(null);
  /** Что ушло на сервер: с этого начинается то, что дописали потом. */
  const sentBase = useRef<Fields | null>(null);
  const [partly, setPartly] = useState(false);
  useLeaveGuard(dirty && !busy && !reloading);

  // несохранённый текст с прошлого раза; на сервере его нет, поэтому после загрузки
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    // на вопрос ответили, пока здесь писали новый ответ: этот текст тоже не теряем
    const draft =
      readDraft(tabStorage, draftKey, saved) ??
      (props.mode === 'edit' && props.own ? readDraft(tabStorage, newKey, saved) : null);
    if (!draft) return;
    if (!same(draft.base, saved)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- черновик есть только в браузере
      setOffer(draft.value);
      return;
    }
    setValue(draft.value);
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только при первом показе
  }, [draftKey]);

  // после того, как снят вопрос браузера «Покинуть страницу?»
  useEffect(() => {
    if (reloading) window.location.reload();
  }, [reloading]);

  const bodyLength = textLength(cleanMultiline(value.body));
  const questionLength = textLength(cleanMultiline(value.questionText));
  const isPublic = value.visibility === 'public';
  // ответ уже был на сайте и его снимают: номер останется за ним
  const withdrawing =
    props.mode === 'edit' && props.answer.visibility === 'public' && value.visibility === 'private';

  function edit(patch: Partial<Fields>) {
    const next = { ...value, ...patch };
    typed.current = next;
    setValue(next);
    // прежний текст ещё предлагаем вернуть — не затираем его
    if (!offer) {
      writeDraft(tabStorage, draftKey, { value: next, base: sentBase.current ?? saved });
    }
    setDone(false);
    setError(null);
  }

  function forget() {
    dropDraft(tabStorage, draftKey);
    dropDraft(tabStorage, newKey);
  }

  function discard() {
    setValue(saved);
    setRestored(false);
    setError(null);
    forget();
    bodyField.current?.focus();
  }

  function takeOffer() {
    if (!offer) return;
    setValue(offer);
    setOffer(null);
    setRestored(true);
    setDone(false);
    forget();
    writeDraft(tabStorage, draftKey, { value: offer, base: saved });
    bodyField.current?.focus();
  }

  function refuseOffer() {
    setOffer(null);
    forget();
    if (dirty) writeDraft(tabStorage, draftKey, { value, base: saved });
    bodyField.current?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || refreshing) return;
    setDone(false);
    if (value.visibility === '') {
      setError({ field: 'visibility', text: t('chooseVisibility') });
      firstChoice.current?.focus();
      return;
    }
    if (bodyLength === 0 || bodyLength > ANSWER_MAX) {
      setError({
        field: 'body',
        text: bodyLength === 0 ? t('required') : t('tooLong', { max: ANSWER_MAX }),
      });
      bodyField.current?.focus();
      return;
    }
    if (isPublic && (questionLength === 0 || questionLength > QUESTION_MAX)) {
      setError({
        field: 'question',
        text: questionLength === 0 ? t('questionRequired') : t('tooLong', { max: QUESTION_MAX }),
      });
      questionField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setPartly(false);
    typed.current = null;
    const sent = value;
    const fields = {
      visibility: value.visibility,
      body: value.body,
      ...(isPublic ? { questionText: value.questionText } : {}),
      topicId: value.topicId || null,
    };
    const r =
      props.mode === 'create'
        ? await postJson(`/api/studio/questions/${props.questionId}`, {
            action: 'answer',
            ...fields,
          })
        : await postJson(
            `/api/studio/answers/${props.answer.id}`,
            { ...fields, seen: props.answer.version },
            'PATCH',
          );
    setBusy(false);
    if (!r.ok) {
      const field =
        r.error === 'bad_answer' ? 'body' : r.error === 'bad_question_text' ? 'question' : null;
      const code = r.error === 'changed' && props.mode === 'edit' ? 'changedForm' : r.error;
      setError({
        field,
        reload: r.error === 'changed' || r.error === 'already_saved',
        text: t.has(`errors.${code}`)
          ? t(`errors.${code}`, { answerMax: ANSWER_MAX, questionMax: QUESTION_MAX })
          : t('errors.generic'),
      });
      return;
    }
    sentBase.current = sent;
    const more = typed.current as Fields | null;
    const added = more !== null && !same(more, sent);
    // о прежнем тексте не решили — он дождётся следующего раза
    if (!offer) {
      forget();
      // дописанное не теряем: форма, которая сейчас появится, вернёт его
      if (added) writeDraft(tabStorage, draftKey, { value: more, base: sent });
    }
    setRestored(false);
    // новый ответ или смена «кому»: форма после обновления будет другой —
    // фокус переходит на строку состояния вопроса
    if (props.mode === 'create' || value.visibility !== props.answer.visibility) {
      focusStateAfterRefresh();
    } else if (added) {
      setPartly(true);
    } else {
      setDone(true);
    }
    startRefresh(() => router.refresh());
  }

  const fieldError = (name: ErrorField) =>
    error?.field === name ? (
      <p id={`${id}-${name}-error`} className="text-sm text-danger">
        {error.text}
      </p>
    ) : null;
  const describe = (name: 'body' | 'question') =>
    [
      `${id}-${name}-hint`,
      `${id}-${name}-count`,
      error?.field === name ? `${id}-${name}-error` : '',
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-5 rounded-3xl border border-line bg-surface p-5"
    >
      <h2 id={`${id}-title`} className="font-serif text-xl font-bold">
        {props.mode === 'create' ? t('title') : t('editTitle')}
      </h2>

      {offer ? (
        <DraftOffer edited={props.mode === 'edit'} onTake={takeOffer} onRefuse={refuseOffer} />
      ) : restored ? (
        <RestoredNote text={t('restored')} action={t('discard')} onDiscard={discard} />
      ) : null}

      <fieldset
        className="flex flex-col gap-3"
        aria-describedby={error?.field === 'visibility' ? `${id}-visibility-error` : undefined}
      >
        <legend className="mb-2 font-semibold">{t('visibility')}</legend>
        {(['public', 'private'] as const).map((v, i) => (
          // подпись — название, пояснение — описание: диктор не читает пояснение дважды
          <label
            key={v}
            className={`flex min-h-11 items-start gap-3 rounded-2xl border p-3 ${
              value.visibility === v ? 'border-accent' : 'border-line'
            }`}
          >
            <input
              ref={i === 0 ? firstChoice : undefined}
              type="radio"
              name={`${id}-visibility`}
              value={v}
              checked={value.visibility === v}
              onChange={() => edit({ visibility: v })}
              aria-labelledby={`${id}-${v}-name`}
              aria-describedby={`${id}-${v}-hint`}
              aria-invalid={error?.field === 'visibility' || undefined}
              className="mt-0.5 size-5 shrink-0 accent-accent"
            />
            <span className="flex flex-col gap-1">
              <span id={`${id}-${v}-name`} className="font-semibold">
                {t(v)}
              </span>
              <span id={`${id}-${v}-hint`} className="text-sm text-ink-2">
                {t(`${v}Hint`)}
              </span>
            </span>
          </label>
        ))}
        {fieldError('visibility')}
        {withdrawing && props.mode === 'edit' && props.answer.number !== null ? (
          <p className="text-sm">{t('withdrawHint', { number: String(props.answer.number) })}</p>
        ) : null}
      </fieldset>

      {isPublic ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-question`} className="font-semibold">
            {t('questionText')}
          </label>
          <p id={`${id}-question-hint`} className="text-sm text-ink-2">
            {t('questionTextHint')}
          </p>
          <textarea
            ref={questionField}
            id={`${id}-question`}
            rows={4}
            dir="auto"
            maxLength={8000}
            value={value.questionText}
            onChange={(event) => edit({ questionText: event.target.value })}
            aria-describedby={describe('question')}
            aria-invalid={error?.field === 'question' || questionLength > QUESTION_MAX || undefined}
            className={`${FIELD} [unicode-bidi:plaintext]`}
          />
          <p
            id={`${id}-question-count`}
            className={`text-sm ${questionLength > QUESTION_MAX ? 'text-danger' : 'text-ink-2'}`}
          >
            {t('count', { count: questionLength, max: QUESTION_MAX })}
          </p>
          {fieldError('question')}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-body`} className="font-semibold">
          {t('body')}
        </label>
        <p id={`${id}-body-hint`} className="text-sm text-ink-2">
          {isPublic ? `${t('bodyHint')} ${t('bodyPublicHint')}` : t('bodyHint')}
        </p>
        <textarea
          ref={bodyField}
          id={`${id}-body`}
          rows={10}
          dir="auto"
          maxLength={40_000}
          value={value.body}
          onChange={(event) => edit({ body: event.target.value })}
          aria-describedby={describe('body')}
          aria-invalid={error?.field === 'body' || bodyLength > ANSWER_MAX || undefined}
          className={`${FIELD} min-h-60 [unicode-bidi:plaintext]`}
        />
        <p
          id={`${id}-body-count`}
          className={`text-sm ${bodyLength > ANSWER_MAX ? 'text-danger' : 'text-ink-2'}`}
        >
          {t('count', { count: bodyLength, max: ANSWER_MAX })}
        </p>
        {fieldError('body')}
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-topic`} className="font-semibold">
          {t('topic')}
        </label>
        <div className="flex flex-col items-start gap-1">
          <select
            id={`${id}-topic`}
            value={value.topicId}
            onChange={(event) => edit({ topicId: event.target.value })}
            className="min-h-12 w-full min-w-0 rounded-xl border border-field bg-surface px-4 text-ink"
          >
            <option value="">{t('noTopic')}</option>
            {props.topics.map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.title}
              </option>
            ))}
          </select>
          {/* в новой вкладке: ответ остаётся здесь, новая тема появится после обновления */}
          <a
            href="/studio/questions/topics"
            target="_blank"
            rel="noopener"
            className="flex min-h-11 items-center text-accent underline underline-offset-4"
          >
            {t('topics')}
            <span className="sr-only"> {t('newTab')}</span>
          </a>
        </div>
      </div>

      {error && error.field === null ? (
        <div className="flex flex-col gap-1">
          <Notice kind="error">{error.text}</Notice>
          {error.reload ? (
            <button
              type="button"
              onClick={() => {
                // пока висел вопрос о прежнем тексте, новый не записывали: он важнее
                if (offer) writeDraft(tabStorage, draftKey, { value, base: saved });
                setReloading(true);
              }}
              className="min-h-11 self-start text-accent underline underline-offset-4"
            >
              {t('reload')}
            </button>
          ) : null}
        </div>
      ) : null}
      {done ? <Notice kind="success">{t('saved')}</Notice> : null}
      {partly && dirty ? <Notice kind="error">{t('partly')}</Notice> : null}
      <button
        type="submit"
        aria-disabled={busy || refreshing || undefined}
        className={`${PRIMARY} self-start`}
      >
        {busy || refreshing ? t('saving') : props.mode === 'create' ? t('send') : t('save')}
      </button>
    </form>
  );
}
