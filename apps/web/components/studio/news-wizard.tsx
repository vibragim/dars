'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { cleanLine, cleanMultiline, textLength } from '@it/shared';
import { postJson } from '@/components/auth/api';
import { postWithKey } from '@/components/keyed-post';
import { Steps } from '@/components/cabinet/steps';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { PostCard } from '@/components/news/post-card';
import { useFormDraft } from '@/components/studio/use-form-draft';
import {
  DraftNotes,
  failureOf,
  FailureNote,
  type WizardFailure,
} from '@/components/studio/wizard-notes';
import { dropKey } from '@/lib/request-key';
import type { NewsForm } from '@/lib/news-form';
import { cleanLink, LIVE_PLATFORMS, liveState, NEWS_LIMITS } from '@/lib/news-limits';
import { isClockTime, zonedTime } from '@/lib/zone-time';

type Field = 'title' | 'body' | 'link' | 'platform' | 'startsOn' | 'startsTime';
type Problem = { field: Field; text: string };
type StepKey = 'kind' | 'text' | 'check';
/** Какая кнопка нажата: подпись «Сохраняем…» — только на ней. */
type Busy = 'publish' | 'draft' | 'save' | null;

const FIELDS: readonly Field[] = ['title', 'body', 'link', 'platform', 'startsOn', 'startsTime'];
const MAX: Partial<Record<Field, number>> = {
  title: NEWS_LIMITS.title,
  body: NEWS_LIMITS.body,
  link: NEWS_LIMITS.link,
};

/**
 * Запись «Новостей» по шагам (ADR 0020): что публикуем (объявление или анонс
 * эфира) → текст, у эфира — когда и где → проверить и опубликовать. Публикуют
 * teacher, editor и assistant; сообщить подписчикам может только teacher
 * (audience не null). Введённое переживает обновление страницы (в этой вкладке).
 */
export function NewsWizard({
  postId,
  version,
  published,
  initial,
  zone,
  today,
  lastDate,
  zoneLabel,
  zoneShort,
  audience,
  notifiedOn,
  liveOn,
}: {
  /** null — новая запись. */
  postId: string | null;
  /** Правка опубликованной записи: одна кнопка «Сохранить изменения». */
  published: boolean;
  /** Версия записи, с которой открыли форму; null — новая. */
  version: string | null;
  initial: NewsForm;
  /** Пояс сайта: время эфира вводят по нему. */
  zone: string;
  /** Сегодня и самый дальний день эфира по времени сайта. */
  today: string;
  lastDate: string;
  /** Пояс словами: «Москва, стандартное время». */
  zoneLabel: string;
  /** Пояс кратко для предпросмотра, как на сайте: «Москва». */
  zoneShort: string;
  /** Сколько человек получат уведомление; null — сообщать может только преподаватель. */
  audience: number | null;
  /**
   * Подписчикам об этой записи уже сообщали (её сняли с публикации и
   * публикуют снова): день словами. Тогда «Сообщить» не отмечено само.
   */
  notifiedOn: string | null;
  /** Эфиры включены на сайте: иначе анонс эфира не создать. */
  liveOn: boolean;
}) {
  const t = useTranslations('cabinet.news');
  const router = useRouter();
  const id = useId();
  const draftKey = postId ? `news:edit:${postId}` : 'news:new';
  const keys: readonly StepKey[] = postId ? ['text', 'check'] : ['kind', 'text', 'check'];
  const [form, setForm] = useState<NewsForm>(initial);
  const [step, setStep] = useState(1);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failure, setFailure] = useState<WizardFailure | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // сообщить подписчикам — по умолчанию да, если есть кому и ещё не сообщали
  const [notify, setNotify] = useState(audience !== null && audience > 0 && notifiedOn === null);
  // поле с ошибкой: фокус — после того, как шаг с ним отрисуется
  const [focusTo, setFocusTo] = useState<{ field: Field; seq: number } | null>(null);
  const current = keys[step - 1]!;
  const live = form.kind === 'live';
  const box = useRef<HTMLDivElement>(null);
  // чем пробовали сохранить: «Сохранить отдельно» повторяет то же самое
  const tried = useRef<Exclude<Busy, null>>('draft');
  const draft = useFormDraft<NewsForm>({
    box,
    draftKey,
    form,
    initial,
    busy: busy !== null,
    // у сохранённой записи вид не меняется: чужой по виду черновик не подходит
    usable: (v) => !postId || v.kind === initial.kind,
    apply: setForm,
  });

  useEffect(() => {
    if (focusTo) document.getElementById(`${id}-${focusTo.field}`)?.focus();
  }, [focusTo, id]);

  const patch = (over: Partial<NewsForm>) => {
    setForm((f) => ({ ...f, ...over }));
    setProblem(null);
  };

  // время эфира оставили прежним: прошедшее можно не менять (правят ссылку на запись)
  const keepTime =
    postId !== null &&
    form.startsOn === initial.startsOn &&
    form.startsTime === initial.startsTime &&
    initial.startsOn !== '';

  function check(): Problem | null {
    const problem = (field: Field, reason: string): Problem => ({
      field,
      text: t(`errors.${field}.${reason}`, { max: MAX[field] ?? 0 }),
    });
    const title = cleanLine(form.title);
    if (title === '') return problem('title', 'empty');
    if (textLength(title) > NEWS_LIMITS.title) return problem('title', 'too_long');
    if (live) {
      if (!form.startsOn) return problem('startsOn', 'empty');
      if (!keepTime && (form.startsOn < today || form.startsOn > lastDate)) {
        return problem('startsOn', 'range');
      }
      if (!form.startsTime) return problem('startsTime', 'empty');
      if (!isClockTime(form.startsTime)) return problem('startsTime', 'bad_time');
      const at = zonedTime(zone, form.startsOn, form.startsTime);
      if (!keepTime && at.getTime() < Date.now() - 60_000) return problem('startsTime', 'past');
      if (!form.platform) return problem('platform', 'empty');
    }
    const link = cleanLink(form.link);
    if (live && !link.ok) return problem('link', link.reason);
    const body = cleanMultiline(form.body);
    if (!live && body === '') return problem('body', 'empty');
    if (textLength(body) > NEWS_LIMITS.body) return problem('body', 'too_long');
    if (!link.ok) return problem('link', link.reason);
    return null;
  }

  function show(p: Problem) {
    setProblem(p);
    setStep(keys.indexOf('text') + 1);
    setFocusTo((f) => ({ field: p.field, seq: (f?.seq ?? 0) + 1 }));
  }

  function next() {
    if (current === 'text') {
      const p = check();
      if (p) return show(p);
    }
    setStep((s) => s + 1);
  }

  /** Возвращённое не нужно: форма снова такая, какой её открыли. */
  function startOver() {
    if (busy) return;
    draft.startOver();
    setForm(initial);
    setProblem(null);
    setFailure(null);
    setStep(1);
  }

  function back() {
    if (busy) return;
    setStep((s) => s - 1);
  }

  async function save(mode: Exclude<Busy, null>) {
    if (busy) return;
    const p = check();
    if (p) return show(p);
    setBusy(mode);
    tried.current = mode;
    setFailure(null);
    const post = {
      kind: form.kind,
      title: form.title,
      body: form.body,
      link: form.link.trim() || null,
      startsOn: live ? form.startsOn || null : null,
      startsTime: live ? form.startsTime || null : null,
      platform: live && form.platform ? form.platform : null,
    };
    const publish = mode === 'publish';
    const tell = publish && notify && audience !== null && audience > 0;
    let recipients: number | null = null;
    let target = postId;
    // правка, публикация и рассылка — один запрос: опубликуется и уйдёт ровно сохранённое
    const r = postId
      ? await postJson(
          `/api/studio/news/${postId}`,
          { ...post, publish, notify: tell, ...(version ? { seen: version } : {}) },
          'PATCH',
        )
      : await postWithKey('/api/studio/news', draftKey, {
          post,
          publish,
          notify: tell,
        });
    if (r.ok) {
      if (!postId) target = String(r.data.id);
      if (typeof r.data.recipients === 'number') recipients = r.data.recipients;
    }
    if (r.ok && target) {
      draft.done();
      const saved =
        mode === 'save'
          ? 'changed'
          : mode === 'draft'
            ? 'draft'
            : recipients !== null
              ? 'notified'
              : 'published';
      router.push(
        `/studio/news/${target}?saved=${saved}${recipients !== null ? `&n=${recipients}` : ''}`,
      );
      // страницы, на которые вернутся кнопкой «Назад», должны показать новое
      router.refresh();
      return;
    }
    setBusy(null);
    if (!r.ok && r.error === 'invalid') {
      const field = String(r.data?.field ?? '') as Field;
      const reason = String(r.data?.reason ?? '');
      const key = `errors.${field}.${reason}`;
      if (FIELDS.includes(field)) {
        return show({
          field,
          text: t.has(key) ? t(key, { max: MAX[field] ?? 0 }) : t('errors.generic'),
        });
      }
    }
    setFailure((f) => failureOf(r, t, '/studio/news', f));
  }

  const titles = keys.map((k) =>
    k === 'text' ? t(live ? 'steps.live' : 'steps.text') : t(`steps.${k}`),
  );
  const err = (field: Field) => (problem?.field === field ? problem.text : null);
  const describedBy = (field: Field, ...more: string[]) =>
    [...more, err(field) ? `${id}-${field}-error` : ''].filter(Boolean).join(' ') || undefined;
  const errorLine = (field: Field) =>
    err(field) ? (
      <p id={`${id}-${field}-error`} className="text-sm text-danger">
        {err(field)}
      </p>
    ) : null;

  const field = 'min-h-12 rounded-xl border border-field bg-surface px-4 text-ink';
  const titleInput = (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${id}-title`} className="font-semibold">
        {t(live ? 'titleLive' : 'title')}
      </label>
      <input
        id={`${id}-title`}
        dir="auto"
        maxLength={1000}
        value={form.title}
        onChange={(e) => patch({ title: e.target.value })}
        aria-invalid={err('title') ? true : undefined}
        aria-describedby={describedBy('title', `${id}-title-count`)}
        className={field}
      />
      <p id={`${id}-title-count`} className="text-sm text-ink-2">
        {t('count', { count: textLength(cleanLine(form.title)), max: NEWS_LIMITS.title })}
      </p>
      {errorLine('title')}
    </div>
  );
  const bodyInput = (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${id}-body`} className="font-semibold">
        {t(live ? 'bodyLive' : 'body')}
      </label>
      <textarea
        id={`${id}-body`}
        rows={live ? 4 : 8}
        dir="auto"
        maxLength={20_000}
        value={form.body}
        onChange={(e) => patch({ body: e.target.value })}
        aria-invalid={err('body') ? true : undefined}
        aria-describedby={describedBy('body', `${id}-body-count`)}
        className="rounded-xl border border-field bg-surface p-4 text-ink"
      />
      <p id={`${id}-body-count`} className="text-sm text-ink-2">
        {t('count', { count: textLength(cleanMultiline(form.body)), max: NEWS_LIMITS.body })}
      </p>
      {errorLine('body')}
    </div>
  );
  const linkInput = (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${id}-link`} className="font-semibold">
        {t(live ? 'linkLive' : 'link')}
      </label>
      <input
        id={`${id}-link`}
        type="url"
        inputMode="url"
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        placeholder="https://"
        maxLength={2000}
        value={form.link}
        onChange={(e) => patch({ link: e.target.value })}
        aria-invalid={err('link') ? true : undefined}
        aria-describedby={describedBy('link', `${id}-link-hint`)}
        className={field}
      />
      <p id={`${id}-link-hint`} className="text-sm text-ink-2">
        {t(live ? 'linkLiveHint' : 'linkHint')}
      </p>
      {errorLine('link')}
    </div>
  );

  // предпросмотр: так запись увидят слушатели (время — по поясу сайта)
  const startsAt =
    live && form.startsOn && isClockTime(form.startsTime)
      ? zonedTime(zone, form.startsOn, form.startsTime)
      : null;
  const cleaned = cleanLink(form.link);
  const previewAt = new Date();

  return (
    <div ref={box} className="flex flex-col gap-5">
      <Steps current={step} titles={titles} />
      <DraftNotes
        draft={draft}
        edited={postId !== null}
        restored={step === 1 ? t('restored') : null}
        onDiscard={startOver}
      />

      {current === 'kind' ? (
        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="sr-only">{t('steps.kind')}</legend>
          {(['announcement', 'live'] as const).map((kind) => {
            const off = kind === 'live' && !liveOn;
            return (
              <label
                key={kind}
                className={`flex min-h-16 items-start gap-3 rounded-2xl border bg-surface p-4 ${
                  form.kind === kind ? 'border-accent' : 'border-line'
                } ${off ? 'opacity-70' : ''}`}
              >
                <input
                  type="radio"
                  name={`${id}-kind`}
                  checked={form.kind === kind}
                  disabled={off}
                  onChange={() => patch({ kind })}
                  aria-describedby={`${id}-kind-${kind}`}
                  className="mt-0.5 size-5 shrink-0 accent-accent"
                />
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="font-semibold">{t(`kind.${kind}`)}</span>
                  <span id={`${id}-kind-${kind}`} className="text-sm text-ink-2">
                    {off ? t('liveOff') : t(`kindHint.${kind}`)}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

      {current === 'text' && !live ? (
        <div className="flex flex-col gap-5">
          {titleInput}
          {bodyInput}
          {linkInput}
        </div>
      ) : null}

      {current === 'text' && live ? (
        <div className="flex flex-col gap-5">
          {titleInput}
          <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-zone`}>
            <legend className="mb-1 font-semibold">{t('when')}</legend>
            <div className="flex flex-wrap gap-4">
              <div className="flex flex-col gap-2">
                <label htmlFor={`${id}-startsOn`} className="text-sm font-semibold">
                  {t('date')}
                </label>
                <input
                  id={`${id}-startsOn`}
                  type="date"
                  min={keepTime ? undefined : today}
                  max={lastDate}
                  value={form.startsOn}
                  onChange={(e) => patch({ startsOn: e.target.value })}
                  aria-invalid={err('startsOn') ? true : undefined}
                  aria-describedby={describedBy('startsOn')}
                  className={field}
                />
              </div>
              <div className="flex flex-col gap-2">
                <label htmlFor={`${id}-startsTime`} className="text-sm font-semibold">
                  {t('time')}
                </label>
                <input
                  id={`${id}-startsTime`}
                  type="time"
                  value={form.startsTime}
                  onChange={(e) => patch({ startsTime: e.target.value.slice(0, 5) })}
                  aria-invalid={err('startsTime') ? true : undefined}
                  aria-describedby={describedBy('startsTime')}
                  className={field}
                />
              </div>
            </div>
            <p id={`${id}-zone`} className="text-sm text-ink-2">
              {t('zoneHint', { zone: zoneLabel })}
            </p>
            {errorLine('startsOn')}
            {errorLine('startsTime')}
          </fieldset>
          <fieldset
            className="flex min-w-0 flex-col gap-2"
            aria-describedby={err('platform') ? `${id}-platform-error` : undefined}
          >
            <legend className="mb-1 font-semibold">{t('platform')}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {LIVE_PLATFORMS.map((platform, i) => (
                <label
                  key={platform}
                  className={`flex min-h-12 items-center gap-3 rounded-xl border bg-surface px-3 ${
                    form.platform === platform ? 'border-accent' : 'border-line'
                  }`}
                >
                  <input
                    id={i === 0 ? `${id}-platform` : undefined}
                    type="radio"
                    name={`${id}-platform`}
                    checked={form.platform === platform}
                    onChange={() => patch({ platform })}
                    className="size-5 shrink-0 accent-accent"
                  />
                  <span className="min-w-0 wrap-anywhere">{t(`platforms.${platform}`)}</span>
                </label>
              ))}
            </div>
            {errorLine('platform')}
          </fieldset>
          {linkInput}
          {bodyInput}
        </div>
      ) : null}

      {current === 'check' ? (
        <div className="flex flex-col gap-4">
          <section aria-labelledby={`${id}-preview`} className="flex flex-col gap-3">
            <h3 id={`${id}-preview`} className="text-sm font-semibold text-ink-2">
              {t('preview')}
            </h3>
            <PostCard
              post={{
                id: 'preview',
                kind: form.kind,
                title: cleanLine(form.title),
                body: cleanMultiline(form.body),
                link: cleaned.ok ? cleaned.link : null,
                platform: live && form.platform ? form.platform : null,
                startsAt,
                publishedAt: previewAt,
                live: startsAt ? liveState(startsAt, previewAt) : null,
              }}
              zone={zone}
              zoneLabel={zoneShort}
              locale="ru"
              level={4}
              full
              now={previewAt}
            />
          </section>
          {published ? (
            <p className="text-ink-2">{t('publishedEditHint')}</p>
          ) : audience === null ? (
            <p className="text-ink-2">{t('notifyTeacherOnly')}</p>
          ) : audience === 0 ? (
            <p className="text-ink-2">{t('notifyNobody')}</p>
          ) : (
            <label className="flex min-h-12 items-start gap-3">
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                aria-describedby={`${id}-notify`}
                className="mt-0.5 size-5 shrink-0 accent-accent"
              />
              <span className="flex flex-col gap-1">
                <span className="font-semibold">{t('notify')}</span>
                <span id={`${id}-notify`} className="flex flex-col gap-1 text-sm text-ink-2">
                  {notifiedOn ? <span>{t('notifiedBefore', { date: notifiedOn })}</span> : null}
                  <span>{t('notifyHint', { count: audience })}</span>
                </span>
              </span>
            </label>
          )}
          {failure ? (
            <FailureNote
              failure={failure}
              onReload={draft.reload}
              onSeparate={() => {
                if (busy) return;
                dropKey(draftKey);
                void save(tried.current);
              }}
            />
          ) : null}
          <div className="flex flex-wrap gap-3">
            {published ? (
              <button
                type="button"
                aria-disabled={busy !== null || undefined}
                onClick={() => void save('save')}
                className={PRIMARY}
              >
                {busy === 'save' ? t('saving') : t('saveChanges')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  aria-disabled={busy !== null || undefined}
                  onClick={() => void save('publish')}
                  className={PRIMARY}
                >
                  {busy === 'publish'
                    ? t('publishing')
                    : notify && audience !== null && audience > 0
                      ? t('publishAndNotify')
                      : t('publish')}
                </button>
                <button
                  type="button"
                  aria-disabled={busy !== null || undefined}
                  onClick={() => void save('draft')}
                  className={SECONDARY}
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
        {step < keys.length ? (
          <button type="button" onClick={next} className={PRIMARY}>
            {t('next')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
