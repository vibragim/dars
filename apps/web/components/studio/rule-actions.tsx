'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { postJson } from '@/components/auth/api';

// цвет рамки задаётся отдельно: два цвета рамки в одном class не гарантируют, какой победит
const base =
  'min-h-11 rounded-xl border bg-surface-2 px-4 text-sm font-semibold disabled:opacity-70';
const button = `${base} border-line`;

/** Событие для общей строки состояния списка: правило после удаления исчезает вместе со своей. */
const STATUS_EVENT = 'import-rules-status';

/**
 * Строка состояния списка правил для экранного диктора: о том, что связь удалена,
 * сообщает она, потому что кнопки удалённого правила уже исчезли.
 */
export function RulesStatus() {
  const [text, setText] = useState('');
  useEffect(() => {
    const show = (event: Event) => setText((event as CustomEvent<string>).detail);
    window.addEventListener(STATUS_EVENT, show);
    return () => window.removeEventListener(STATUS_EVENT, show);
  }, []);
  return (
    <p aria-live="polite" className="sr-only">
      {text}
    </p>
  );
}

/**
 * Кнопки правила: проверить сейчас, выключить/включить, открыть плейлист слушателям
 * (преподаватель, если плейлист создал помощник), удалить. Удаление — с вопросом и
 * кнопкой «Отмена»; после удаления фокус переходит к списку.
 */
export function RuleActions({
  id,
  enabled,
  title,
  labelledBy,
  canShow,
  trashed,
  published,
}: {
  id: string;
  enabled: boolean;
  /** Название плейлиста — для вопроса перед удалением. */
  title: string;
  /** id заголовка правила: кнопки разных правил различимы для экранного диктора. */
  labelledBy: string;
  /** Плейлист скрыт от слушателей, а смотрящий может его открыть. */
  canShow: boolean;
  /** Плейлист сайта в корзине: включать связь не с чем. */
  trashed: boolean;
  /** Сколько в плейлисте опубликованных уроков — от этого зависит, увидят ли его сразу. */
  published: number;
}) {
  const t = useTranslations('studio.sync');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const questionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  const errorText = (code: string) =>
    t.has(`ruleErrors.${code}`)
      ? t(`ruleErrors.${code}`)
      : t.has(`errors.${code}`)
        ? t(`errors.${code}`)
        : t('errors.generic');

  function cancel() {
    setConfirming(false);
    setMessage(null);
    // фокус возвращается на «Удалить связь», который снова на месте
    requestAnimationFrame(() => deleteRef.current?.focus());
  }

  async function run(action: 'check' | 'enable' | 'disable' | 'show' | 'delete') {
    setBusy(true);
    setMessage(null);
    const r =
      action === 'delete'
        ? await postJson(`/api/studio/import/rules/${id}`, {}, 'DELETE')
        : await postJson(`/api/studio/import/rules/${id}`, { action });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) {
      setMessage({ ok: false, text: errorText(r.error) });
      // вопрос об удалении закрылся вместе с кнопками — фокус обратно на «Удалить связь»
      if (action === 'delete') requestAnimationFrame(() => deleteRef.current?.focus());
      return;
    }
    if (action === 'delete') {
      // правила больше нет: сообщает общая строка состояния, фокус — к заголовку списка
      window.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: t('deleted', { title }) }));
      document.getElementById('rules')?.focus();
    } else {
      const done = {
        check: t('checkQueued'),
        enable: t('enabledNow'),
        disable: t('disabledNow'),
        show: t(published > 0 ? 'shownVisible' : 'shownEmpty'),
      }[action];
      setMessage({ ok: true, text: done });
      // кнопка «Показать» исчезнет — фокус на заголовок правила, а не в никуда
      if (action === 'show') document.getElementById(labelledBy)?.focus();
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <div className="flex flex-col gap-3 rounded-xl border border-danger p-3">
          <p id={questionId} className="text-sm">
            {t('confirmDeleteQuestion', { title })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={`${base} border-danger text-danger`}
              disabled={busy}
              aria-describedby={questionId}
              onClick={() => run('delete')}
            >
              {t('confirmDelete')}
            </button>
            <button
              ref={cancelRef}
              type="button"
              className={button}
              disabled={busy}
              aria-describedby={questionId}
              onClick={cancel}
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-2">
          {canShow ? (
            <button
              type="button"
              className={`${base} border-accent`}
              disabled={busy}
              onClick={() => run('show')}
            >
              {t('show')}
            </button>
          ) : null}
          {enabled ? (
            <button type="button" className={button} disabled={busy} onClick={() => run('check')}>
              {t('checkNow')}
            </button>
          ) : null}
          {trashed && !enabled ? null : (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => run(enabled ? 'disable' : 'enable')}
            >
              {t(enabled ? 'disable' : 'enable')}
            </button>
          )}
          <button
            ref={deleteRef}
            type="button"
            className={button}
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            {t('delete')}
          </button>
        </div>
      )}
      <p
        aria-live="polite"
        className={`text-sm ${message?.ok === false ? 'text-danger' : 'text-ink-2'}`}
      >
        {message?.text}
      </p>
    </div>
  );
}
