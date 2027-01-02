'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { postJson, type ApiResult } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { dropDraft, readDraft, same, tabStorage, writeDraft } from '@/lib/draft-store';
import { PRIMARY, SECONDARY } from './parts';

type Result = { error: string; force?: () => void } | { changed: boolean } | null;

/**
 * Сохранение настроек сайта: одно состояние кнопки, ошибок и «готово» на все экраны.
 * initial — что показано на странице при открытии: уходит вместе с правкой, чтобы
 * сервер не дал затереть то, что за это время сохранил кто-то другой.
 * draft — что в полях сейчас: несохранённое переживает уход со страницы, а
 * закрытие вкладки браузер переспрашивает.
 */
export function useSave<T extends Record<string, unknown>>(
  initial?: T,
  draft?: { value: T; restore: (value: T) => void },
) {
  const [base, setBase] = useState(initial);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  /** Растёт с каждой правкой полей: видно, что правили и во время сохранения. */
  const edits = useRef(0);
  const [restored, setRestored] = useState(false);
  /** Уходим намеренно: переспрашивать не нужно. */
  const [leaving, setLeaving] = useState(false);
  const dirty = Boolean(draft && base && !same(draft.value, base));
  useLeaveGuard(dirty && !leaving);

  const draftKey = initial ? `site:${Object.keys(initial).join('+')}` : null;
  const value = draft?.value;
  const restore = draft?.restore;
  const loaded = useRef(false);
  useEffect(() => {
    if (!draftKey || !initial || !value || !base || !restore || leaving) return;
    if (loaded.current) {
      writeDraft(tabStorage, draftKey, { value, base });
      return;
    }
    loaded.current = true;
    // черновик есть только в браузере, поэтому после загрузки страницы
    const left = readDraft(tabStorage, draftKey, initial);
    if (!left) return;
    restore(left.value);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- см. выше
    setBase(left.base);
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- пишем, когда поменялись поля
  }, [draftKey, base, leaving, same(value, base) ? '' : JSON.stringify(value)]);
  useEffect(() => {
    if (leaving) window.location.reload();
  }, [leaving]);
  /** Забыть несохранённое и показать то, что на сайте. */
  function discard() {
    if (draftKey) dropDraft(tabStorage, draftKey);
    setLeaving(true);
  }

  async function run(request: () => Promise<ApiResult>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setResult(null);
    const sent = edits.current;
    const r = await request();
    setBusy(false);
    if (!r.ok) {
      setResult({ error: r.error });
      return false;
    }
    // дописали, пока шло сохранение: «Сохранено» было бы неправдой
    if (edits.current === sent)
      setResult({ changed: Array.isArray(r.data.changed) ? r.data.changed.length > 0 : true });
    router.refresh();
    return true;
  }
  async function save(patch: Record<string, unknown>, force = false): Promise<boolean> {
    const ok = await run(async () => {
      // force — «сохранить моё» после конфликта: сервер возьмёт из моего только то,
      // что я менял, а чужие правки в остальном оставит
      const body = base ? { ...patch, base, force } : patch;
      const r = await postJson('/api/studio/site', body);
      if (r.ok) {
        setBase((prev) => prev && { ...prev, ...patch });
        setRestored(false);
      }
      return r;
    });
    if (!ok) {
      setResult((prev) =>
        prev && 'error' in prev && prev.error === 'changed_elsewhere'
          ? { ...prev, force: () => void save(patch, true) }
          : prev,
      );
    }
    return ok;
  }
  return {
    busy,
    result,
    restored,
    discard,
    /** Поля поменяли: старое «Сохранено» больше не правда. */
    reset: () => {
      edits.current += 1;
      setResult(null);
    },
    run,
    save,
  };
}

export function SaveBar({
  busy,
  result,
  label,
  hideButton = false,
  restored = false,
  discard,
}: {
  busy: boolean;
  result: Result;
  label?: string;
  /** Сохранять уже нечего, осталось показать итог. */
  hideButton?: boolean;
  /** В полях то, что не сохранили в прошлый раз. */
  restored?: boolean;
  discard?: () => void;
}) {
  const t = useTranslations('cabinet');
  const code = result && 'error' in result ? result.error : null;
  return (
    <div className="flex flex-col gap-3">
      {restored ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-4">
          <p role="status">{t('draft.restored')}</p>
          <button
            type="button"
            onClick={discard}
            className="min-h-11 self-start text-start text-accent underline underline-offset-4"
          >
            {t('draft.discard')}
          </button>
        </div>
      ) : null}
      {hideButton ? null : (
        <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
          {busy ? t('saving') : (label ?? t('save'))}
        </button>
      )}
      {code ? (
        <Notice kind="error">
          {t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic')}
        </Notice>
      ) : null}
      {code === 'changed_elsewhere' ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={SECONDARY} onClick={discard}>
            {t('conflict.reload')}
          </button>
          <button
            type="button"
            className={SECONDARY}
            onClick={result && 'force' in result ? result.force : undefined}
          >
            {t('conflict.keepMine')}
          </button>
        </div>
      ) : null}
      {result && 'changed' in result ? (
        <>
          <Notice kind="success">{result.changed ? t('saved') : t('nothingChanged')}</Notice>
          {result.changed ? (
            <Link
              href="/studio/settings/history"
              className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
            >
              {t('undoLink')}
            </Link>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
