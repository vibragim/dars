'use client';

import Link from '@/components/link';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { logout } from '@/components/auth/logout';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { calendarDay } from '@/lib/activity-form';
import { dropDraft, readDraft, tabStorage, writeDraft } from '@/lib/draft-store';
import type { QuizQuestionJson, QuizResultJson } from '@/lib/poll-view';

type Saved = { answers: Record<string, string[]> };
const NONE: Saved = { answers: {} };
const draftKey = (id: string) => `quiz:${id}`;

/**
 * Прохождение теста: все вопросы на одной странице, проверяет сервер. Ответы
 * живут в этой вкладке браузера, пока тест не сдан: обновление страницы или
 * вход посередине их не теряют. После сдачи — счёт, верные ответы, пояснения и
 * когда повторить (1, 7, 30 дней).
 */
export function QuizRunner({
  quizId,
  questions,
  canTake,
  loginHref,
}: {
  quizId: string;
  questions: QuizQuestionJson[];
  canTake: 'ok' | 'sign_in' | 'verify_email';
  loginHref: string;
}) {
  const t = useTranslations('quizzes');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [result, setResult] = useState<QuizResultJson | null>(null);
  const [busy, setBusy] = useState(false);
  // login — рядом ссылка «Войти» (вышли из аккаунта, пока отвечали)
  const [error, setError] = useState<{ text: string; seq: number; login?: boolean } | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const firstInputs = useRef(new Map<string, HTMLInputElement>());
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const fail = (text: string, login = false) =>
    setError((e) => ({ text, seq: (e?.seq ?? 0) + 1, ...(login ? { login } : {}) }));
  const answered = questions.filter((q) => (answers[q.id]?.length ?? 0) > 0).length;
  useLeaveGuard(answered > 0 && result === null && !busy);

  // ответы до обновления страницы или до входа
  useEffect(() => {
    const saved = readDraft(tabStorage, draftKey(quizId), NONE)?.value.answers ?? {};
    const byId = new Map(questions.map((q) => [q.id, q]));
    const fresh: Record<string, string[]> = {};
    for (const [qid, picks] of Object.entries(saved)) {
      const q = byId.get(qid);
      if (!q || !Array.isArray(picks)) continue;
      const known = new Set(q.options.map((o) => o.id));
      const ok = picks.filter((p) => typeof p === 'string' && known.has(p));
      if (ok.length > 0) fresh[qid] = q.multiple ? ok : ok.slice(0, 1);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- запись есть только в браузере
    if (Object.keys(fresh).length > 0) setAnswers(fresh);
  }, [quizId, questions]);

  useEffect(() => {
    if (result) resultHeading.current?.focus();
  }, [result]);

  function pick(question: QuizQuestionJson, option: string, on: boolean) {
    setError(null);
    setMissing((m) => m.filter((q) => q !== question.id));
    setAnswers((all) => {
      const now = all[question.id] ?? [];
      const next = question.multiple
        ? on
          ? [...now, option]
          : now.filter((o) => o !== option)
        : [option];
      const updated = { ...all, [question.id]: next };
      writeDraft<Saved>(tabStorage, draftKey(quizId), {
        value: { answers: updated },
        base: NONE,
      });
      return updated;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (canTake === 'sign_in') {
      router.push(loginHref);
      return;
    }
    const left = questions.filter((q) => (answers[q.id]?.length ?? 0) === 0).map((q) => q.id);
    if (left.length > 0) {
      setMissing(left);
      fail(t('errors.incomplete', { count: left.length }));
      firstInputs.current.get(left[0]!)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/quizzes/${quizId}`, {
      answers: questions.map((q) => ({ questionId: q.id, optionIds: answers[q.id] ?? [] })),
    });
    setBusy(false);
    if (r.ok) {
      dropDraft(tabStorage, draftKey(quizId));
      setResult(r.data.result as QuizResultJson);
      // «Мои тесты» и карточки на сайте — с новым результатом
      router.refresh();
      return;
    }
    // incomplete от сервера — вопросы теста уже не те, что на странице
    const code =
      r.status === 401 ? 'unauthorized' : r.error === 'incomplete' ? 'bad_answer' : r.error;
    const minutes = Math.max(1, Math.ceil((r.retryAfterSec ?? 60) / 60));
    fail(
      t.has(`errors.${code}`) ? t(`errors.${code}`, { minutes }) : t('errors.generic'),
      code === 'unauthorized',
    );
  }

  function again() {
    setResult(null);
    setAnswers({});
    setMissing([]);
    top.current?.scrollIntoView({ block: 'start' });
    // фокус — на первый вопрос, чтобы с клавиатуры начать сразу
    requestAnimationFrame(() => firstInputs.current.get(questions[0]!.id)?.focus());
  }

  if (result) {
    // день срока посчитал сервер по поясу сайта: показываем ровно его
    const due = result.review.dueOn ? calendarDay(result.review.dueOn, locale, false) : null;
    return (
      <section aria-labelledby={`${id}-result`} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2 rounded-2xl border border-accent bg-surface p-5">
          <h2
            ref={resultHeading}
            id={`${id}-result`}
            tabIndex={-1}
            className="font-serif text-2xl font-bold outline-none"
          >
            {t('score', { score: result.score, total: result.total })}
          </h2>
          <p className="text-ink-2">
            {result.score === result.total ? t('allRight') : t('someWrong')}
          </p>
          {due ? <p>{t('reviewOn', { date: due })}</p> : <p>{t('reviewDone')}</p>}
        </div>
        <ol className="flex flex-col gap-4">
          {result.questions.map((q, i) => (
            <li
              key={q.id}
              className={`flex flex-col gap-3 rounded-2xl border bg-surface p-5 ${q.right ? 'border-line' : 'border-danger'}`}
            >
              <h3 className="flex flex-col gap-1 font-semibold">
                <span
                  className={`flex items-center gap-1 text-sm ${q.right ? 'text-success' : 'text-danger'}`}
                >
                  <Icon name={q.right ? 'check' : 'close'} width={18} height={18} />
                  {q.right ? t('right') : t('wrong')}
                </span>
                <span dir="auto" className="align-page whitespace-pre-line wrap-anywhere">
                  {t('number', { number: i + 1 })} {q.text}
                </span>
              </h3>
              <ul className="flex flex-col gap-2">
                {q.options.map((o) => {
                  const correct = q.correctIds.includes(o.id);
                  const chosen = q.chosen.includes(o.id);
                  return (
                    <li
                      key={o.id}
                      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 ${correct ? 'border-success' : chosen ? 'border-danger' : 'border-line'}`}
                    >
                      <span dir="auto" className="min-w-0 wrap-anywhere">
                        {o.text}
                      </span>
                      {correct ? (
                        <span className="text-sm font-semibold text-success">{t('correct')}</span>
                      ) : null}
                      {chosen ? (
                        <span className="text-sm text-ink-2">{t('yourAnswer')}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {q.explanation ? (
                <p dir="auto" className="align-page whitespace-pre-line text-ink-2">
                  {q.explanation}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={again} className={PRIMARY}>
            {t('again')}
          </button>
          <Link href="/me/tests" className={SECONDARY}>
            {t('myTests')}
          </Link>
        </div>
      </section>
    );
  }

  return (
    <div ref={top} className="flex flex-col gap-5">
      {canTake === 'verify_email' ? (
        <p className="rounded-2xl border border-line bg-surface p-5">{t('verifyEmail')}</p>
      ) : null}
      {canTake === 'sign_in' ? (
        <p className="rounded-2xl border border-line bg-surface p-5">{t('signInHint')}</p>
      ) : null}
      <form onSubmit={submit} noValidate className="flex flex-col gap-5">
        <ol className="flex flex-col gap-4">
          {questions.map((q, i) => {
            const lost = missing.includes(q.id);
            return (
              <li key={q.id}>
                <fieldset
                  aria-describedby={
                    [q.multiple ? `${id}-${q.id}-many` : '', lost ? `${id}-${q.id}-lost` : '']
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  className={`flex min-w-0 flex-col gap-3 rounded-2xl border bg-surface p-5 ${lost ? 'border-danger' : 'border-line'}`}
                >
                  <legend className="sr-only">
                    {t('number', { number: i + 1 })} {q.text}
                  </legend>
                  <p aria-hidden="true" className="flex items-start gap-2 font-semibold">
                    <span className="shrink-0 text-ink-2">{t('number', { number: i + 1 })}</span>
                    <span dir="auto" className="min-w-0 whitespace-pre-line wrap-anywhere">
                      {q.text}
                    </span>
                  </p>
                  {q.multiple ? (
                    <p id={`${id}-${q.id}-many`} className="text-sm text-ink-2">
                      {t('many')}
                    </p>
                  ) : null}
                  {q.options.map((o, j) => (
                    <label
                      key={o.id}
                      className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-line px-4 py-2 has-checked:border-accent"
                    >
                      <input
                        ref={
                          j === 0
                            ? (el) => {
                                if (el) firstInputs.current.set(q.id, el);
                                else firstInputs.current.delete(q.id);
                              }
                            : undefined
                        }
                        type={q.multiple ? 'checkbox' : 'radio'}
                        name={`q-${q.id}`}
                        value={o.id}
                        checked={answers[q.id]?.includes(o.id) ?? false}
                        onChange={(e) => pick(q, o.id, e.target.checked)}
                        className="size-5 shrink-0 accent-accent"
                      />
                      <span dir="auto" className="min-w-0 wrap-anywhere">
                        {o.text}
                      </span>
                    </label>
                  ))}
                  {lost ? (
                    <p id={`${id}-${q.id}-lost`} className="text-sm text-danger">
                      {t('noAnswer')}
                    </p>
                  ) : null}
                </fieldset>
              </li>
            );
          })}
        </ol>
        <p className="text-sm text-ink-2">
          {t('progress', { done: answered, total: questions.length })}
        </p>
        {error ? (
          <p key={error.seq} role="alert" className="text-danger">
            {error.text}
            {error.login ? (
              <>
                {' '}
                <Link href={loginHref} className="font-semibold underline underline-offset-4">
                  {t('login')}
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        {canTake === 'verify_email' ? (
          // там, где была бы кнопка «Проверить»: что сделать, чтобы проверить ответы
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-5">
            <p>{t('verifyEmailAction')}</p>
            <SwitchAccount loginHref={loginHref} />
          </div>
        ) : (
          <button
            type="submit"
            aria-disabled={busy || undefined}
            className={`${PRIMARY} self-start`}
          >
            {canTake === 'sign_in' ? t('loginToCheck') : busy ? t('checking') : t('check')}
          </button>
        )}
      </form>
    </div>
  );
}

/** Выйти и войти тем способом, где есть подтверждённая почта; ответы ждут в этой вкладке. */
function SwitchAccount({ loginHref }: { loginHref: string }) {
  const t = useTranslations('quizzes');
  const router = useRouter();
  const tMe = useTranslations('me');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={async () => {
          if (busy) return;
          setBusy(true);
          setFailed(false);
          const r = await logout();
          if (!r.ok) {
            setBusy(false);
            setFailed(true);
            return;
          }
          router.push(loginHref);
          router.refresh();
        }}
        className={`${SECONDARY} self-start`}
      >
        {t('switchAccount')}
      </button>
      {failed ? (
        <p role="alert" className="text-danger">
          {tMe('logoutFailed')}
        </p>
      ) : null}
    </>
  );
}
