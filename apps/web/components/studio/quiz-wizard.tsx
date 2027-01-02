'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { cleanLine, cleanMultiline, textLength } from '@it/shared';
import { postJson } from '@/components/auth/api';
import { postWithKey } from '@/components/keyed-post';
import { Steps } from '@/components/cabinet/steps';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { PlacePicker } from '@/components/studio/place-picker';
import { useFormDraft } from '@/components/studio/use-form-draft';
import {
  DraftNotes,
  failureOf,
  FailureNote,
  type WizardFailure,
} from '@/components/studio/wizard-notes';
import { dropKey } from '@/lib/request-key';
import {
  emptyQuestion,
  type QuizForm,
  type QuizFormOption,
  type QuizFormQuestion,
} from '@/lib/activity-form';
import { QUIZ_LIMITS } from '@/lib/poll-limits';

type Option = QuizFormOption;
type Question = QuizFormQuestion;

type Field =
  | 'title'
  | 'intro'
  | 'questions'
  | 'question'
  | 'explanation'
  | 'options'
  | 'option'
  | 'correct'
  | 'place';
/** option — номер варианта с ошибкой: туда фокус и пометка; correct — не отмечен верный. */
type Problem = { field: Field; question?: number; option?: number; text: string };
/** Какая кнопка нажата: подпись «Сохраняем…» — только на ней. */
type Busy = 'publish' | 'draft' | null;
const MAX: Partial<Record<Field, number>> = {
  title: QUIZ_LIMITS.title,
  intro: QUIZ_LIMITS.intro,
  question: QUIZ_LIMITS.question,
  explanation: QUIZ_LIMITS.explanation,
  option: QUIZ_LIMITS.option,
};
const STEP_OF: Record<Field, number> = {
  title: 1,
  intro: 1,
  questions: 2,
  question: 2,
  explanation: 2,
  options: 2,
  option: 2,
  correct: 2,
  place: 3,
};

/**
 * Тест по шагам (ADR 0019): название → вопросы с верными ответами → где
 * показать → проверить и опубликовать. Публикует только преподаватель; у
 * опубликованного теста (locked) правятся только тексты: число вопросов,
 * вариантов и верные ответы остаются, иначе прошлые попытки потеряли бы смысл.
 */
export function QuizWizard({
  quizId,
  version,
  initial,
  canPublish,
  locked,
}: {
  quizId: string | null;
  /** Версия записи, с которой открыли форму; null — новая. */
  version: string | null;
  initial: QuizForm;
  canPublish: boolean;
  locked: boolean;
}) {
  const t = useTranslations('cabinet.quizzes');
  const router = useRouter();
  const id = useId();
  const draftKey = quizId ? `quiz:edit:${quizId}` : 'quiz:new';
  const [form, setForm] = useState<QuizForm>(initial);
  const [step, setStep] = useState(1);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failure, setFailure] = useState<WizardFailure | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // убранный вопрос можно вернуть, пока не поменяли порядок или состав
  const [removed, setRemoved] = useState<{ question: Question; index: number } | null>(null);
  // «ещё у урока или плейлиста» выбрано, а сам урок — ещё нет
  const [attach, setAttach] = useState(initial.place !== null);
  const box = useRef<HTMLDivElement>(null);
  // чем пробовали сохранить: «Сохранить отдельно» повторяет то же самое
  const tried = useRef<Exclude<Busy, null>>('draft');
  const draft = useFormDraft<QuizForm>({
    box,
    draftKey,
    form,
    initial,
    busy: busy !== null,
    // у опубликованного теста черновик с другим устройством не подходит
    usable: (v) => Array.isArray(v.questions) && (!locked || sameShape(v, initial)),
    apply: (v) => {
      setForm(v);
      setAttach(v.place !== null);
      setRemoved(null);
    },
  });

  const patch = (over: Partial<QuizForm>) => {
    setForm((f) => ({ ...f, ...over }));
    setProblem(null);
  };
  const patchQuestion = (i: number, over: Partial<Question>) =>
    patch({ questions: form.questions.map((q, j) => (j === i ? { ...q, ...over } : q)) });
  const patchOption = (i: number, k: number, over: Partial<Option>) =>
    patchQuestion(i, {
      options: form.questions[i]!.options.map((o, j) => (j === k ? { ...o, ...over } : o)),
    });

  function check(upTo: number): Problem | null {
    const title = cleanLine(form.title);
    if (title === '') return { field: 'title', text: t('errors.title.empty') };
    if (textLength(title) > QUIZ_LIMITS.title) {
      return { field: 'title', text: t('errors.too_long', { max: QUIZ_LIMITS.title }) };
    }
    if (textLength(cleanMultiline(form.intro)) > QUIZ_LIMITS.intro) {
      return { field: 'intro', text: t('errors.too_long', { max: QUIZ_LIMITS.intro }) };
    }
    if (upTo < 2) return null;
    if (form.questions.length === 0)
      return { field: 'questions', text: t('errors.questions.too_few') };
    for (const [question, q] of form.questions.entries()) {
      const text = cleanMultiline(q.text);
      if (text === '') return { field: 'question', question, text: t('errors.question.empty') };
      if (textLength(text) > QUIZ_LIMITS.question) {
        return {
          field: 'question',
          question,
          text: t('errors.too_long', { max: QUIZ_LIMITS.question }),
        };
      }
      if (textLength(cleanMultiline(q.explanation)) > QUIZ_LIMITS.explanation) {
        return {
          field: 'explanation',
          question,
          text: t('errors.too_long', { max: QUIZ_LIMITS.explanation }),
        };
      }
      for (const [option, o] of q.options.entries()) {
        if (cleanLine(o.text) === '') {
          return { field: 'option', question, option, text: t('errors.option.empty') };
        }
        if (textLength(cleanLine(o.text)) > QUIZ_LIMITS.option) {
          return {
            field: 'option',
            question,
            option,
            text: t('errors.too_long', { max: QUIZ_LIMITS.option }),
          };
        }
      }
      // из двух совпавших — второй: обычно его только что и ввели
      const keys = q.options.map((o) => cleanLine(o.text).toLocaleLowerCase('ru'));
      const twin = keys.findIndex((k, i) => keys.indexOf(k) !== i);
      if (twin >= 0) {
        return { field: 'options', question, option: twin, text: t('errors.options.duplicate') };
      }
      if (!q.options.some((o) => o.correct)) {
        return { field: 'correct', question, text: t('errors.options.no_correct') };
      }
    }
    if (upTo < 3) return null;
    if (attach && !form.place) return { field: 'place', text: t('errors.place.choose') };
    return null;
  }

  function targetId(p: Pick<Problem, 'field' | 'question' | 'option'>): string {
    if (p.field === 'title' || p.field === 'intro' || p.field === 'place')
      return `${id}-${p.field}`;
    if (p.field === 'questions') return `${id}-add`;
    const q = `${id}-q${p.question ?? 0}`;
    if (p.field === 'question') return q;
    if (p.field === 'explanation') return `${q}-x`;
    if (p.field === 'option' || p.field === 'options') return `${q}-o${p.option ?? 0}`;
    if (p.field === 'correct') return `${q}-c0`;
    return `${id}-title`;
  }

  function show(p: Problem) {
    setProblem(p);
    setStep(STEP_OF[p.field]);
    requestAnimationFrame(() => document.getElementById(targetId(p))?.focus());
  }

  function next() {
    const p = check(step);
    if (p) return show(p);
    setRemoved(null);
    setStep((s) => s + 1);
  }

  /** Возвращённое не нужно: форма снова такая, какой её открыли. */
  function startOver() {
    if (busy) return;
    draft.startOver();
    setForm(initial);
    setAttach(initial.place !== null);
    setRemoved(null);
    setProblem(null);
    setFailure(null);
    setStep(1);
  }

  function back() {
    if (busy) return;
    setRemoved(null);
    setStep((s) => s - 1);
  }

  async function save(publish: boolean) {
    if (busy) return;
    const p = check(4);
    if (p) return show(p);
    setBusy(publish ? 'publish' : 'draft');
    tried.current = publish ? 'publish' : 'draft';
    setFailure(null);
    // id вопросов и вариантов — только у исправления опубликованного: по ним
    // сервер узнаёт, что форма та же (черновик переписывается целиком)
    const withId = (itemId: string | undefined) => (locked && itemId ? { id: itemId } : {});
    const quiz = {
      title: form.title,
      intro: form.intro.trim() === '' ? null : form.intro,
      place: form.place ? { kind: form.place.kind, id: form.place.id } : null,
      questions: form.questions.map((q) => ({
        ...withId(q.id),
        text: q.text,
        explanation: q.explanation.trim() === '' ? null : q.explanation,
        options: q.options.map((o) => ({ ...withId(o.id), text: o.text, correct: o.correct })),
      })),
    };
    // правка черновика и публикация — один запрос: опубликуется ровно сохранённое
    const r = quizId
      ? await postJson(
          `/api/studio/quizzes/${quizId}`,
          { ...quiz, publish: publish && !locked, ...(version ? { seen: version } : {}) },
          'PATCH',
        )
      : await postWithKey('/api/studio/quizzes', draftKey, {
          quiz,
          publish,
        });
    const target = quizId ?? (r.ok ? String(r.data.id) : null);
    if (r.ok && target) {
      draft.done();
      router.push(
        `/studio/tests/${target}?saved=${locked ? 'fixed' : publish ? 'published' : 'draft'}`,
      );
      // страницы, на которые вернутся кнопкой «Назад», должны показать новое
      router.refresh();
      return;
    }
    setBusy(null);
    if (!r.ok && r.error === 'invalid') {
      const reason = String(r.data?.reason ?? '');
      const sent = String(r.data?.field ?? '');
      // «нет верного ответа» сервер сообщает про варианты; фокус — на галочку
      const field = (sent === 'options' && reason === 'no_correct' ? 'correct' : sent) as Field;
      if (Object.hasOwn(STEP_OF, field)) {
        const question = typeof r.data?.question === 'number' ? r.data.question : undefined;
        const option = typeof r.data?.option === 'number' ? r.data.option : undefined;
        const key = reason === 'too_long' ? 'errors.too_long' : `errors.${sent}.${reason}`;
        return show({
          field,
          ...(question === undefined ? {} : { question }),
          ...(option === undefined ? {} : { option }),
          text: t.has(key) ? t(key, { max: MAX[field] ?? 0 }) : t('errors.generic'),
        });
      }
    }
    setFailure((f) => failureOf(r, t, '/studio/tests', f));
  }

  const titles = [t('steps.title'), t('steps.questions'), t('steps.place'), t('steps.check')];
  const err = (field: Field, question?: number) =>
    problem && problem.field === field && problem.question === question ? problem.text : null;
  const move = (i: number, by: -1 | 1) => {
    const list = [...form.questions];
    const [q] = list.splice(i, 1);
    list.splice(i + by, 0, q!);
    patch({ questions: list });
    setRemoved(null);
    requestAnimationFrame(() => document.getElementById(`${id}-q${i + by}`)?.focus());
  };
  const removeQuestion = (i: number) => {
    setRemoved({ question: form.questions[i]!, index: i });
    patch({ questions: form.questions.filter((_, j) => j !== i) });
    // кнопка исчезла вместе с вопросом: фокус — на «Вернуть»
    requestAnimationFrame(() => document.getElementById(`${id}-undo`)?.focus());
  };
  const undoRemove = () => {
    if (!removed) return;
    const list = [...form.questions];
    const at = Math.min(removed.index, list.length);
    list.splice(at, 0, removed.question);
    patch({ questions: list });
    setRemoved(null);
    requestAnimationFrame(() => document.getElementById(`${id}-q${at}`)?.focus());
  };
  const removeOption = (i: number, k: number) => {
    const options = form.questions[i]!.options.filter((_, j) => j !== k);
    patchQuestion(i, { options });
    const at = Math.min(k, options.length - 1);
    requestAnimationFrame(() => document.getElementById(`${id}-q${i}-o${at}`)?.focus());
  };

  return (
    <div ref={box} className="flex flex-col gap-5">
      <Steps current={step} titles={titles} />
      <DraftNotes
        draft={draft}
        edited={quizId !== null}
        restored={step === 1 ? t('restored') : null}
        onDiscard={startOver}
      />

      {step === 1 ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-title`} className="font-semibold">
              {t('title')}
            </label>
            <input
              id={`${id}-title`}
              dir="auto"
              maxLength={1000}
              value={form.title}
              onChange={(e) => patch({ title: e.target.value })}
              aria-invalid={err('title') ? true : undefined}
              aria-describedby={`${id}-title-hint${err('title') ? ` ${id}-title-error` : ''}`}
              className="min-h-12 rounded-xl border border-field bg-surface px-4 text-ink"
            />
            <p id={`${id}-title-hint`} className="text-sm text-ink-2">
              {t('titleHint')}
            </p>
            {err('title') ? (
              <p id={`${id}-title-error`} className="text-sm text-danger">
                {err('title')}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-intro`} className="font-semibold">
              {t('intro')}
            </label>
            <textarea
              id={`${id}-intro`}
              rows={3}
              dir="auto"
              maxLength={8000}
              value={form.intro}
              onChange={(e) => patch({ intro: e.target.value })}
              aria-invalid={err('intro') ? true : undefined}
              aria-describedby={err('intro') ? `${id}-intro-error` : undefined}
              className="rounded-xl border border-field bg-surface p-4 text-ink"
            />
            {err('intro') ? (
              <p id={`${id}-intro-error`} className="text-sm text-danger">
                {err('intro')}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-4">
          {locked ? (
            <p className="rounded-xl border border-line bg-surface-2 p-3">{t('lockedHint')}</p>
          ) : (
            <p className="text-ink-2">{t('questionsHint')}</p>
          )}
          {removed ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-2 p-3"
            >
              <span>{t('removed', { number: removed.index + 1 })}</span>
              <button
                id={`${id}-undo`}
                type="button"
                onClick={undoRemove}
                className="min-h-11 px-2 text-accent underline underline-offset-4"
              >
                {t('undo', { number: removed.index + 1 })}
              </button>
            </div>
          ) : null}
          <ol className="flex flex-col gap-4">
            {form.questions.map((q, i) => {
              const qid = `${id}-q${i}`;
              // ошибка вариантов этого вопроса: пустой, длинный, повтор, нет верного
              const optionsError =
                problem &&
                problem.question === i &&
                (problem.field === 'option' ||
                  problem.field === 'options' ||
                  problem.field === 'correct')
                  ? problem
                  : null;
              const badOption = (k: number) =>
                optionsError !== null &&
                optionsError.field !== 'correct' &&
                optionsError.option === k;
              return (
                <li key={i}>
                  <fieldset
                    aria-labelledby={`${qid}-label`}
                    className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 id={`${qid}-label`} className="font-semibold">
                        {t('questionN', { number: i + 1 })}
                      </h3>
                      {locked ? null : (
                        <div className="flex gap-1">
                          <IconButton
                            icon="up"
                            label={t('moveUp', { number: i + 1 })}
                            disabled={i === 0}
                            onClick={() => move(i, -1)}
                          />
                          <IconButton
                            icon="down"
                            label={t('moveDown', { number: i + 1 })}
                            disabled={i === form.questions.length - 1}
                            onClick={() => move(i, 1)}
                          />
                          <IconButton
                            icon="trash"
                            label={t('removeQuestion', { number: i + 1 })}
                            disabled={form.questions.length === 1}
                            onClick={() => removeQuestion(i)}
                          />
                        </div>
                      )}
                    </div>
                    <label htmlFor={qid} className="sr-only">
                      {t('questionText', { number: i + 1 })}
                    </label>
                    <textarea
                      id={qid}
                      rows={2}
                      dir="auto"
                      maxLength={4000}
                      value={q.text}
                      onChange={(e) => patchQuestion(i, { text: e.target.value })}
                      aria-invalid={err('question', i) ? true : undefined}
                      aria-describedby={err('question', i) ? `${qid}-error` : undefined}
                      placeholder={t('questionPlaceholder')}
                      className="rounded-xl border border-field bg-surface p-3 text-ink placeholder:text-ink-2"
                    />
                    {err('question', i) ? (
                      <p id={`${qid}-error`} className="text-sm text-danger">
                        {err('question', i)}
                      </p>
                    ) : null}

                    <fieldset
                      className="flex min-w-0 flex-col gap-2"
                      aria-describedby={optionsError ? `${qid}-options-error` : undefined}
                    >
                      <legend className="mb-1 text-sm font-semibold">{t('optionsLegend')}</legend>
                      {q.options.map((o, k) => (
                        // на телефоне — текст строкой, под ним «Верный» и «Убрать»
                        <div
                          key={k}
                          className="grid grid-cols-[1fr_auto] items-center gap-2 sm:flex"
                        >
                          <input
                            id={`${qid}-o${k}`}
                            dir="auto"
                            maxLength={1500}
                            value={o.text}
                            onChange={(e) => patchOption(i, k, { text: e.target.value })}
                            aria-label={t('optionText', { number: k + 1 })}
                            aria-invalid={badOption(k) ? true : undefined}
                            aria-describedby={badOption(k) ? `${qid}-options-error` : undefined}
                            className="col-span-2 min-h-12 min-w-0 rounded-xl border border-field bg-surface px-3 text-ink sm:flex-1"
                          />
                          <label className="flex min-h-12 shrink-0 items-center gap-2 justify-self-start rounded-xl border border-line px-3 has-checked:border-success">
                            <input
                              id={`${qid}-c${k}`}
                              type="checkbox"
                              checked={o.correct}
                              disabled={locked}
                              onChange={(e) => patchOption(i, k, { correct: e.target.checked })}
                              aria-label={t('correctOption', { number: k + 1 })}
                              aria-invalid={optionsError?.field === 'correct' ? true : undefined}
                              aria-describedby={
                                optionsError?.field === 'correct'
                                  ? `${qid}-options-error`
                                  : undefined
                              }
                              className="size-5 accent-accent"
                            />
                            <span aria-hidden="true" className="text-sm">
                              {t('correct')}
                            </span>
                          </label>
                          {!locked && q.options.length > QUIZ_LIMITS.minOptions ? (
                            <IconButton
                              icon="trash"
                              label={t('removeOption', { number: k + 1 })}
                              onClick={() => removeOption(i, k)}
                            />
                          ) : null}
                        </div>
                      ))}
                      {optionsError ? (
                        <p id={`${qid}-options-error`} className="text-sm text-danger">
                          {optionsError.text}
                        </p>
                      ) : null}
                      {!locked && q.options.length < QUIZ_LIMITS.maxOptions ? (
                        <button
                          type="button"
                          onClick={() => {
                            patchQuestion(i, {
                              options: [...q.options, { text: '', correct: false }],
                            });
                            const n = q.options.length;
                            requestAnimationFrame(() =>
                              document.getElementById(`${qid}-o${n}`)?.focus(),
                            );
                          }}
                          className="flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
                        >
                          <Icon name="plus" width={18} height={18} />
                          {t('addOption')}
                        </button>
                      ) : null}
                    </fieldset>

                    <label htmlFor={`${qid}-x`} className="text-sm font-semibold">
                      {t('explanation')}
                    </label>
                    <textarea
                      id={`${qid}-x`}
                      rows={2}
                      dir="auto"
                      maxLength={8000}
                      value={q.explanation}
                      onChange={(e) => patchQuestion(i, { explanation: e.target.value })}
                      aria-invalid={err('explanation', i) ? true : undefined}
                      aria-describedby={`${qid}-x-hint${err('explanation', i) ? ` ${qid}-x-error` : ''}`}
                      className="rounded-xl border border-field bg-surface p-3 text-ink"
                    />
                    <p id={`${qid}-x-hint`} className="text-sm text-ink-2">
                      {t('explanationHint')}
                    </p>
                    {err('explanation', i) ? (
                      <p id={`${qid}-x-error`} className="text-sm text-danger">
                        {err('explanation', i)}
                      </p>
                    ) : null}
                  </fieldset>
                </li>
              );
            })}
          </ol>
          {err('questions') ? <p className="text-sm text-danger">{err('questions')}</p> : null}
          {!locked && form.questions.length < QUIZ_LIMITS.questions ? (
            <button
              id={`${id}-add`}
              type="button"
              onClick={() => {
                patch({ questions: [...form.questions, emptyQuestion()] });
                setRemoved(null);
                const n = form.questions.length;
                requestAnimationFrame(() => document.getElementById(`${id}-q${n}`)?.focus());
              }}
              className={`${SECONDARY} self-start`}
            >
              <Icon name="plus" className="me-2" />
              {t('addQuestion')}
            </button>
          ) : null}
        </div>
      ) : null}

      {step === 3 ? (
        <PlacePicker
          value={form.place}
          onChange={(place) => patch({ place })}
          attach={attach}
          onAttach={(on) => {
            setAttach(on);
            setProblem(null);
          }}
          focusId={`${id}-place`}
          error={err('place')}
        />
      ) : null}

      {step === 4 ? (
        <div className="flex flex-col gap-4">
          <section
            aria-labelledby={`${id}-preview`}
            className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-5"
          >
            <h3 id={`${id}-preview`} className="text-sm font-semibold text-ink-2">
              {t('preview')}
            </h3>
            <p className="font-serif text-xl font-bold wrap-anywhere">
              <bdi>{cleanLine(form.title)}</bdi>
            </p>
            <p className="text-ink-2">
              {t('summary', { count: form.questions.length })} ·{' '}
              {form.place
                ? t('whereAlso', { kind: t(`kind.${form.place.kind}`), title: form.place.title })
                : t('whereNews')}
            </p>
            <ol className="flex list-decimal flex-col gap-2 ps-5">
              {form.questions.map((q, i) => (
                <li key={i} className="wrap-anywhere">
                  <span dir="auto">{cleanMultiline(q.text)}</span>
                  <span className="block text-sm text-success">
                    {t('rightAnswers', {
                      list: q.options
                        .filter((o) => o.correct)
                        .map((o) => cleanLine(o.text))
                        .join('; '),
                    })}
                  </span>
                </li>
              ))}
            </ol>
          </section>
          {canPublish || locked ? null : <p className="text-ink-2">{t('helperHint')}</p>}
          {failure ? (
            <FailureNote
              failure={failure}
              onReload={draft.reload}
              onSeparate={() => {
                if (busy) return;
                dropKey(draftKey);
                void save(tried.current === 'publish');
              }}
            />
          ) : null}
          <div className="flex flex-wrap gap-3">
            {locked ? (
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={() => void save(false)}
                className={PRIMARY}
              >
                {busy ? t('saving') : t('saveFix')}
              </button>
            ) : (
              <>
                {canPublish ? (
                  <button
                    type="button"
                    aria-disabled={busy !== null || undefined}
                    onClick={() => void save(true)}
                    className={PRIMARY}
                  >
                    {busy === 'publish' ? t('publishing') : t('publish')}
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-disabled={busy !== null || undefined}
                  onClick={() => void save(false)}
                  className={canPublish ? SECONDARY : PRIMARY}
                >
                  {busy === 'draft' ? t('saving') : t('saveDraft')}
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3">
        {step > 1 ? (
          <button
            type="button"
            onClick={back}
            className={SECONDARY}
            aria-disabled={busy !== null || undefined}
          >
            {t('back')}
          </button>
        ) : null}
        {step < 4 ? (
          <button type="button" onClick={next} className={PRIMARY}>
            {t('next')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Устройство теста то же: число вопросов, вариантов и верные ответы. */
function sameShape(a: QuizForm, b: QuizForm): boolean {
  return (
    a.questions.length === b.questions.length &&
    a.questions.every(
      (q, i) =>
        q.options.length === b.questions[i]!.options.length &&
        q.options.every((o, j) => o.correct === b.questions[i]!.options[j]!.correct),
    )
  );
}

function IconButton({
  icon,
  label,
  onClick,
  disabled = false,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="grid size-11 shrink-0 place-items-center rounded-xl border border-line text-ink-2 disabled:opacity-40"
    >
      <Icon name={icon} />
    </button>
  );
}
