'use client';

import { useLocale, useTranslations } from 'next-intl';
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
import { calendarDay, type PollForm } from '@/lib/activity-form';
import { POLL_LIMITS } from '@/lib/poll-limits';

type Problem = {
  field: 'question' | 'options' | 'place' | 'closesOn';
  text: string;
  /** Номер варианта с ошибкой (с нуля): туда и ставим фокус. */
  option?: number;
};
const STEP_OF: Record<Problem['field'], number> = {
  question: 1,
  options: 1,
  place: 2,
  closesOn: 2,
};
/** Какая кнопка нажата: подпись «Сохраняем…» — только на ней. */
type Busy = 'publish' | 'draft' | null;

/**
 * Опрос по шагам (ADR 0019): вопрос и варианты → где показать и до какого дня →
 * проверить и опубликовать. Помощник сохраняет черновик, публикуют teacher и
 * editor. Введённое переживает обновление страницы (в этой вкладке браузера).
 */
export function PollWizard({
  pollId,
  version,
  initial,
  canPublish,
  today,
  lastDate,
  zoneLabel,
}: {
  /** null — новый опрос. */
  pollId: string | null;
  /** Версия записи, с которой открыли форму; null — новая. */
  version: string | null;
  initial: PollForm;
  canPublish: boolean;
  /** Сегодня и самый дальний срок по времени сайта: границы для даты. */
  today: string;
  lastDate: string;
  /** Пояс сайта словами: «Москва, стандартное время». */
  zoneLabel: string;
}) {
  const t = useTranslations('cabinet.polls');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const optionId = (i: number) => (i === 0 ? `${id}-options` : `${id}-o${i}`);
  const draftKey = pollId ? `poll:edit:${pollId}` : 'poll:new';
  const [form, setForm] = useState<PollForm>(initial);
  const [step, setStep] = useState(1);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failure, setFailure] = useState<WizardFailure | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // «ещё у урока или плейлиста» выбрано, а сам урок — ещё нет
  const [attach, setAttach] = useState(initial.place !== null);
  // «До даты» выбрано, а сама дата — ещё нет (или её стёрли)
  const [dated, setDated] = useState(initial.closesOn !== '');
  const box = useRef<HTMLDivElement>(null);
  // чем пробовали сохранить: «Сохранить отдельно» повторяет то же самое
  const tried = useRef<Exclude<Busy, null>>('draft');
  const draft = useFormDraft<PollForm>({
    box,
    draftKey,
    form,
    initial,
    busy: busy !== null,
    usable: (v) => Array.isArray(v.options),
    apply: (v) => {
      setForm(v);
      setAttach(v.place !== null);
      setDated(v.closesOn !== '');
    },
  });

  const patch = (over: Partial<PollForm>) => {
    setForm((f) => ({ ...f, ...over }));
    setProblem(null);
  };

  function check(upTo: number): Problem | null {
    const question = cleanMultiline(form.question);
    if (question === '') return { field: 'question', text: t('errors.question.empty') };
    if (textLength(question) > POLL_LIMITS.question) {
      return {
        field: 'question',
        text: t('errors.question.too_long', { max: POLL_LIMITS.question }),
      };
    }
    const options = form.options.map(cleanLine);
    if (options.length < POLL_LIMITS.minOptions) {
      return { field: 'options', text: t('errors.options.empty') };
    }
    const empty = options.findIndex((o) => o === '');
    if (empty >= 0) return { field: 'options', option: empty, text: t('errors.options.empty') };
    const long = options.findIndex((o) => textLength(o) > POLL_LIMITS.option);
    if (long >= 0) {
      return {
        field: 'options',
        option: long,
        text: t('errors.options.too_long', { max: POLL_LIMITS.option }),
      };
    }
    // из двух совпавших — второй: обычно его только что и ввели
    const lower = options.map((o) => o.toLocaleLowerCase('ru'));
    const twin = lower.findIndex((o, i) => lower.indexOf(o) !== i);
    if (twin >= 0) return { field: 'options', option: twin, text: t('errors.options.duplicate') };
    if (upTo < 2) return null;
    if (attach && !form.place) return { field: 'place', text: t('errors.place.choose') };
    if (dated && form.closesOn === '') {
      return { field: 'closesOn', text: t('errors.closesOn.bad_date') };
    }
    if (form.closesOn !== '' && (form.closesOn < today || form.closesOn > lastDate)) {
      return { field: 'closesOn', text: t('errors.closesOn.range') };
    }
    return null;
  }

  function show(p: Problem) {
    setProblem(p);
    setStep(STEP_OF[p.field]);
    const target = p.option === undefined ? `${id}-${p.field}` : optionId(p.option);
    // поле с ошибкой — после того, как шаг отрисуется
    requestAnimationFrame(() => document.getElementById(target)?.focus());
  }

  function next() {
    const p = check(step);
    if (p) return show(p);
    setStep((s) => s + 1);
  }

  /** Возвращённое не нужно: форма снова такая, какой её открыли. */
  function startOver() {
    if (busy) return;
    draft.startOver();
    setForm(initial);
    setAttach(initial.place !== null);
    setDated(initial.closesOn !== '');
    setProblem(null);
    setFailure(null);
    setStep(1);
  }

  function back() {
    if (busy) return;
    setStep((s) => s - 1);
  }

  function removeOption(i: number) {
    const options = form.options.filter((_, j) => j !== i);
    patch({ options });
    // кнопка исчезла вместе с вариантом: фокус — на вставший на его место
    const at = Math.min(i, options.length - 1);
    requestAnimationFrame(() => document.getElementById(optionId(at))?.focus());
  }

  async function save(publish: boolean) {
    if (busy) return;
    const p = check(2);
    if (p) return show(p);
    setBusy(publish ? 'publish' : 'draft');
    tried.current = publish ? 'publish' : 'draft';
    setFailure(null);
    const poll = {
      question: form.question,
      options: form.options,
      multiple: form.multiple,
      place: form.place ? { kind: form.place.kind, id: form.place.id } : null,
      closesOn: form.closesOn || null,
    };
    // правка черновика и публикация — один запрос: опубликуется ровно сохранённое,
    // а не удалось опубликовать — не сохранится и правка
    const seen = version ? { seen: version } : {};
    const r = pollId
      ? await postJson(`/api/studio/polls/${pollId}`, { ...poll, publish, ...seen }, 'PATCH')
      : await postWithKey('/api/studio/polls', draftKey, {
          poll,
          publish,
        });
    const target = pollId ?? (r.ok ? String(r.data.id) : null);
    if (r.ok && target) {
      draft.done();
      router.push(`/studio/polls/${target}?saved=${publish ? 'published' : 'draft'}`);
      // страницы, на которые вернутся кнопкой «Назад», должны показать новое
      router.refresh();
      return;
    }
    setBusy(null);
    if (!r.ok && r.error === 'invalid') {
      const field = String(r.data?.field ?? '') as Problem['field'];
      const reason = String(r.data?.reason ?? '');
      const option = typeof r.data?.option === 'number' ? r.data.option : undefined;
      if (Object.hasOwn(STEP_OF, field)) {
        const key = `errors.${field}.${reason}`;
        return show({
          field,
          ...(option === undefined ? {} : { option }),
          text: t.has(key)
            ? t(key, { max: field === 'question' ? POLL_LIMITS.question : POLL_LIMITS.option })
            : t('errors.generic'),
        });
      }
    }
    setFailure((f) => failureOf(r, t, '/studio/polls', f));
  }

  const titles = [t('steps.text'), t('steps.place'), t('steps.check')];
  const err = (field: Problem['field']) => (problem?.field === field ? problem.text : null);

  return (
    <div ref={box} className="flex flex-col gap-5">
      <Steps current={step} titles={titles} />
      <DraftNotes
        draft={draft}
        edited={pollId !== null}
        restored={step === 1 ? t('restored') : null}
        onDiscard={startOver}
      />

      {step === 1 ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-question`} className="font-semibold">
              {t('question')}
            </label>
            <textarea
              id={`${id}-question`}
              rows={3}
              dir="auto"
              maxLength={2000}
              value={form.question}
              onChange={(e) => patch({ question: e.target.value })}
              aria-invalid={err('question') ? true : undefined}
              aria-describedby={`${id}-question-count${err('question') ? ` ${id}-question-error` : ''}`}
              className="rounded-xl border border-field bg-surface p-4 text-ink"
            />
            <p id={`${id}-question-count`} className="text-sm text-ink-2">
              {t('count', {
                count: textLength(cleanMultiline(form.question)),
                max: POLL_LIMITS.question,
              })}
            </p>
            {err('question') ? (
              <p id={`${id}-question-error`} className="text-sm text-danger">
                {err('question')}
              </p>
            ) : null}
          </div>

          <fieldset
            className="flex min-w-0 flex-col gap-3"
            aria-describedby={err('options') ? `${id}-options-error` : undefined}
          >
            <legend className="mb-1 font-semibold">{t('options')}</legend>
            {form.options.map((option, i) => (
              <div key={i} className="flex items-center gap-2">
                <label htmlFor={optionId(i)} className="sr-only">
                  {t('option', { number: i + 1 })}
                </label>
                <span aria-hidden="true" className="w-6 shrink-0 text-end text-ink-2">
                  {i + 1}.
                </span>
                <input
                  id={optionId(i)}
                  dir="auto"
                  maxLength={1000}
                  value={option}
                  onChange={(e) =>
                    patch({ options: form.options.map((o, j) => (j === i ? e.target.value : o)) })
                  }
                  aria-invalid={err('options') && problem?.option === i ? true : undefined}
                  aria-describedby={
                    err('options') && problem?.option === i ? `${id}-options-error` : undefined
                  }
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4 text-ink"
                />
                {form.options.length > POLL_LIMITS.minOptions ? (
                  <button
                    type="button"
                    onClick={() => removeOption(i)}
                    aria-label={t('removeOption', { number: i + 1 })}
                    className="grid size-12 shrink-0 place-items-center rounded-xl border border-line text-ink-2"
                  >
                    <Icon name="trash" />
                  </button>
                ) : null}
              </div>
            ))}
            {form.options.length < POLL_LIMITS.maxOptions ? (
              <button
                type="button"
                onClick={() => {
                  patch({ options: [...form.options, ''] });
                  const n = form.options.length;
                  requestAnimationFrame(() => document.getElementById(optionId(n))?.focus());
                }}
                className={`${SECONDARY} self-start`}
              >
                <Icon name="plus" className="me-2" />
                {t('addOption')}
              </button>
            ) : (
              <p className="text-sm text-ink-2">
                {t('maxOptions', { max: POLL_LIMITS.maxOptions })}
              </p>
            )}
            {err('options') ? (
              <p id={`${id}-options-error`} className="text-sm text-danger">
                {err('options')}
              </p>
            ) : null}
          </fieldset>

          <label className="flex min-h-12 items-start gap-3">
            <input
              type="checkbox"
              checked={form.multiple}
              onChange={(e) => patch({ multiple: e.target.checked })}
              aria-describedby={`${id}-multiple`}
              className="mt-0.5 size-5 shrink-0 accent-accent"
            />
            <span className="flex flex-col gap-1">
              <span className="font-semibold">{t('multiple')}</span>
              <span id={`${id}-multiple`} className="text-sm text-ink-2">
                {t('multipleHint')}
              </span>
            </span>
          </label>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="flex flex-col gap-6">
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
          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 font-semibold">{t('deadline')}</legend>
            <label className="flex min-h-12 items-center gap-3">
              <input
                type="radio"
                name={`${id}-deadline`}
                checked={!dated}
                onChange={() => {
                  setDated(false);
                  patch({ closesOn: '' });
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
                  patch({ closesOn: form.closesOn || today });
                }}
                className="size-5 accent-accent"
              />
              {t('untilDate')}
            </label>
            {dated ? (
              <div className="flex flex-col gap-2 ps-8">
                <label htmlFor={`${id}-closesOn`} className="text-sm font-semibold">
                  {t('lastDay')}
                </label>
                <input
                  id={`${id}-closesOn`}
                  type="date"
                  min={today}
                  max={lastDate}
                  value={form.closesOn}
                  onChange={(e) => patch({ closesOn: e.target.value })}
                  aria-invalid={err('closesOn') ? true : undefined}
                  aria-describedby={`${id}-closesOn-hint${err('closesOn') ? ` ${id}-closesOn-error` : ''}`}
                  className="min-h-12 self-start rounded-xl border border-field bg-surface px-4 text-ink"
                />
                <p id={`${id}-closesOn-hint`} className="text-sm text-ink-2">
                  {t('lastDayHint', { zone: zoneLabel })}
                </p>
                {err('closesOn') ? (
                  <p id={`${id}-closesOn-error`} className="text-sm text-danger">
                    {err('closesOn')}
                  </p>
                ) : null}
              </div>
            ) : null}
          </fieldset>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="flex flex-col gap-4">
          <section
            aria-labelledby={`${id}-preview`}
            className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-5"
          >
            <h3 id={`${id}-preview`} className="text-sm font-semibold text-ink-2">
              {t('preview')}
            </h3>
            <p
              dir="auto"
              className="font-serif text-xl font-bold whitespace-pre-line wrap-anywhere"
            >
              {cleanMultiline(form.question)}
            </p>
            {form.multiple ? <p className="text-sm text-ink-2">{t('multiple')}</p> : null}
            <ul className="flex list-disc flex-col gap-1 ps-5">
              {form.options.map((o, i) => (
                <li key={i} dir="auto" className="wrap-anywhere">
                  {cleanLine(o)}
                </li>
              ))}
            </ul>
          </section>
          <dl className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-x-3">
              <dt className="text-ink-2">{t('where')}</dt>
              <dd className="min-w-0 wrap-anywhere">
                {form.place
                  ? t('whereAlso', { kind: t(`kind.${form.place.kind}`), title: form.place.title })
                  : t('whereNews')}
              </dd>
            </div>
            <div className="flex flex-wrap gap-x-3">
              <dt className="text-ink-2">{t('deadline')}</dt>
              <dd>
                {form.closesOn
                  ? t('untilDay', { date: calendarDay(form.closesOn, locale) })
                  : t('noDeadline')}
              </dd>
            </div>
          </dl>
          {canPublish ? null : <p className="text-ink-2">{t('helperHint')}</p>}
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
        {step < 3 ? (
          <button type="button" onClick={next} className={PRIMARY}>
            {t('next')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
