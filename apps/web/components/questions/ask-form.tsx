'use client';

import Link from '@/components/link';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { cleanMultiline, textLength } from '@it/shared';
import { Notice } from '@/components/auth/ui';
import { PRIMARY } from '@/components/cabinet/styles';
import { postWithKey } from '@/components/keyed-post';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { dropKey } from '@/lib/request-key';
import { QUESTION_MAX, QUESTION_MIN } from '@/lib/question-limits';

type Similar = { number: number; questionText: string; topic: string | null };
type Failure = { code: string; minutes?: number };

const FORM = 'question:new';
/** Сколько ждать подсказку «Возможно, ответ уже есть» после последней буквы. */
const SIMILAR_DELAY_MS = 500;

/**
 * Форма вопроса. Автор скрыт на сервере (ADR 0018); здесь — счётчик знаков,
 * подсказка похожих ответов и галочка «сообщить на почту». Текст не теряется:
 * при любой ошибке он остаётся в поле, при уходе со страницы браузер переспросит.
 */
export function AskForm() {
  const t = useTranslations('questions');
  const router = useRouter();
  const id = useId();
  const [text, setText] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sent, setSent] = useState(false);
  const [found, setFound] = useState<Similar[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const clean = cleanMultiline(text);
  const length = textLength(clean);
  const tooLong = length > QUESTION_MAX;
  // текст перезагрузку не переживает, и ключ не должен: дальше напишут другой вопрос
  useEffect(() => dropKey(FORM), []);
  useLeaveGuard(clean !== '' && !busy);

  useEffect(() => {
    if (textLength(clean) < QUESTION_MIN) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch('/api/questions/similar', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: clean.slice(0, 500) }),
        credentials: 'same-origin',
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        // отказ (слишком часто, сбой) — прежняя подсказка была к другому тексту: убрать
        .then((data: { items?: Similar[] } | null) =>
          setFound(data && Array.isArray(data.items) ? data.items : []),
        )
        // нет связи — так же; отменили (текст изменился) — ждём новую подсказку
        .catch(() => {
          if (!controller.signal.aborted) setFound([]);
        });
    }, SIMILAR_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [clean]);
  // пока ждём новую подсказку, показываем прежнюю: список не мигает на каждой букве,
  // и диктор не слышит «Возможно, ответ уже есть» снова и снова
  const similar = length >= QUESTION_MIN ? found : [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setSent(false);
    if (length < QUESTION_MIN || tooLong) {
      setFailure({ code: tooLong ? 'too_long' : 'too_short' });
      field.current?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    const r = await postWithKey('/api/questions', FORM, { text, notify });
    setBusy(false);
    if (r.ok) {
      dropKey(FORM);
      setText('');
      setFound([]);
      setSent(true);
      // «Мои вопросы» по кнопке «Назад» покажут и этот вопрос
      router.refresh();
      return;
    }
    // первый вопрос дошёл, а этот — уже другой: следующая отправка — с новым ключом
    if (r.error === 'already_sent') dropKey(FORM);
    setFailure({
      code: r.error,
      ...(r.retryAfterSec ? { minutes: Math.max(1, Math.ceil(r.retryAfterSec / 60)) } : {}),
    });
    if (r.error === 'too_short' || r.error === 'too_long') field.current?.focus();
  }

  const lengthError = failure?.code === 'too_short' || failure?.code === 'too_long';
  const message = failure
    ? t.has(`ask.errors.${failure.code}`)
      ? t(`ask.errors.${failure.code}`, {
          min: QUESTION_MIN,
          max: QUESTION_MAX,
          minutes: failure.minutes ?? 1,
        })
      : t('ask.errors.generic')
    : null;
  const describedBy = [`${id}-privacy`, `${id}-count`, lengthError ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-text`} className="font-semibold">
          {t('ask.label')}
        </label>
        <p id={`${id}-privacy`} className="text-sm text-ink-2">
          {t('ask.privacy')}
        </p>
        <textarea
          ref={field}
          id={`${id}-text`}
          name="text"
          rows={6}
          dir="auto"
          maxLength={8000}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setSent(false);
            if (lengthError) setFailure(null);
            // текст стал коротким: прежняя подсказка — уже о другом вопросе
            if (textLength(cleanMultiline(event.target.value)) < QUESTION_MIN) setFound([]);
          }}
          aria-describedby={describedBy}
          aria-invalid={lengthError || tooLong ? true : undefined}
          className="min-h-40 rounded-xl border border-field bg-surface p-4 text-ink placeholder:text-ink-2"
        />
        <p id={`${id}-count`} className={`text-sm ${tooLong ? 'text-danger' : 'text-ink-2'}`}>
          {t('ask.count', { count: length, max: QUESTION_MAX })}
        </p>
        {lengthError && message ? (
          <p id={`${id}-error`} className="text-sm text-danger">
            {message}
          </p>
        ) : null}
      </div>

      {/* диктору — одна строка о подсказке, а не весь список на каждую паузу в наборе */}
      <p aria-live="polite" className="sr-only">
        {similar.length > 0 ? t('similar.title') : ''}
      </p>
      {similar.length > 0 ? (
        <section
          aria-labelledby={`${id}-similar`}
          className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-4"
        >
          <h3 id={`${id}-similar`} className="font-semibold">
            {t('similar.title')}
          </h3>
          <p className="text-sm text-ink-2">{t('similar.hint')}</p>
          <ul className="flex flex-col gap-1">
            {similar.map((s) => (
              <li key={s.number}>
                <a
                  href={`/q/${s.number}`}
                  target="_blank"
                  rel="noopener"
                  className="flex min-h-11 items-baseline gap-2 py-1 text-accent underline underline-offset-4"
                >
                  <span className="shrink-0">{t('number', { number: String(s.number) })}</span>
                  <span dir="auto" className="line-clamp-2 wrap-anywhere">
                    {s.questionText}
                  </span>
                  <span className="sr-only">{t('newTab')}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* подпись — название, пояснение — описание: диктор не читает пояснение дважды */}
      <label className="flex min-h-11 items-start gap-3">
        <input
          type="checkbox"
          name="notify"
          checked={notify}
          onChange={(event) => setNotify(event.target.checked)}
          aria-labelledby={`${id}-notify-name`}
          aria-describedby={`${id}-notify`}
          className="mt-0.5 size-5 shrink-0 accent-accent"
        />
        <span className="flex flex-col gap-1">
          <span id={`${id}-notify-name`} className="font-semibold">
            {t('ask.notify')}
          </span>
          <span id={`${id}-notify`} className="text-sm text-ink-2">
            {t('ask.notifyHint')}
          </span>
        </span>
      </label>

      {failure && !lengthError && message ? <Notice kind="error">{message}</Notice> : null}
      {sent || failure?.code === 'already_sent' ? (
        <div className="flex flex-col gap-2">
          {sent ? <Notice kind="success">{t('ask.sent')}</Notice> : null}
          <Link
            href="/questions/my"
            className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
          >
            {t('my.title')}
          </Link>
        </div>
      ) : null}

      <button type="submit" aria-disabled={busy || undefined} className={`${PRIMARY} self-start`}>
        {busy ? t('ask.sending') : t('ask.send')}
      </button>
    </form>
  );
}
