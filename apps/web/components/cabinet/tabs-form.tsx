'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { directionOf, LOCALE_NAMES, type Locale, type LocalizedText } from '@it/shared';
import { Field, Notice } from '@/components/auth/ui';
import { Icon } from '@/components/icons';
import { isReadyTab } from '@/lib/site-tabs';
import { SaveBar, useSave } from './use-save';

type Tab = { key: string; label: LocalizedText; visible: boolean; isDefault: boolean };
const navOf = (tabs: Tab[]) => tabs.map(({ key, label, visible }) => ({ key, label, visible }));
const ARROW =
  'grid size-11 place-items-center rounded-xl border border-line bg-surface aria-disabled:opacity-40';

/** Вкладки сайта: название, порядок, показать или скрыть. */
export function TabsForm({
  initial,
  main,
  others,
}: {
  initial: Tab[];
  main: Locale;
  others: Locale[];
}) {
  const t = useTranslations('cabinet.tabs');
  const [tabs, setTabs] = useState(initial);
  const [moved, setMoved] = useState('');
  const { busy, result, restored, discard, reset, save } = useSave(
    { nav: navOf(initial) },
    {
      value: { nav: navOf(tabs) },
      restore: ({ nav }) => {
        const back = nav.flatMap((n) => {
          const tab = initial.find((i) => i.key === n.key);
          return tab ? [{ ...tab, ...n }] : [];
        });
        if (back.length === initial.length) setTabs(back);
      },
    },
  );
  const visible = tabs.filter((tab) => tab.visible);
  // раздел, которого ещё нет, слушатель не увидит: в «не меньше двух» он не считается
  const badCount = visible.length > 5 || visible.filter((tab) => isReadyTab(tab.key)).length < 2;

  const change = (key: string, over: Partial<Tab>) => {
    reset();
    setTabs((prev) => prev.map((tab) => (tab.key === key ? { ...tab, ...over } : tab)));
  };
  function move(index: number, by: -1 | 1) {
    const to = index + by;
    const tab = tabs[index];
    if (!tab || to < 0 || to >= tabs.length) return;
    reset();
    const next = tabs.filter((x) => x.key !== tab.key);
    next.splice(to, 0, tab);
    setTabs(next);
    setMoved(t('moved', { name: tab.label[main] ?? '', position: to + 1 }));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (badCount) return;
    void save({ nav: navOf(tabs) });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <ol className="flex flex-col gap-3">
        {tabs.map((tab, i) => (
          <li
            key={tab.key}
            className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[min(9rem,100%)] flex-1">
                <Field
                  label={t('label')}
                  value={tab.label[main] ?? ''}
                  required
                  maxLength={20}
                  lang={main}
                  dir={directionOf(main)}
                  onChange={(e) =>
                    change(tab.key, { label: { ...tab.label, [main]: e.target.value } })
                  }
                />
              </div>
              {([-1, 1] as const).map((by) => (
                <button
                  key={by}
                  type="button"
                  onClick={() => move(i, by)}
                  aria-disabled={i + by < 0 || i + by >= tabs.length || undefined}
                  aria-label={t(by < 0 ? 'up' : 'down', { name: tab.label[main] ?? '' })}
                  className={ARROW}
                >
                  <Icon name={by < 0 ? 'up' : 'down'} />
                </button>
              ))}
            </div>
            {tab.isDefault ? (
              <p className="text-sm text-ink-2">{t('default')}</p>
            ) : (
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={tab.visible}
                  onChange={(e) => change(tab.key, { visible: e.target.checked })}
                  className="size-5 accent-accent"
                />
                {t('visible')}
              </label>
            )}
            {isReadyTab(tab.key) ? null : <p className="text-sm text-ink-2">{t('notReady')}</p>}
            {others.length > 0 ? (
              <details>
                <summary className="min-h-11 py-2.5 cursor-pointer text-sm text-accent">
                  {t('otherLanguages')}
                </summary>
                <div className="mt-3 flex flex-col gap-3">
                  {others.map((locale) => (
                    <Field
                      key={locale}
                      label={LOCALE_NAMES[locale]}
                      value={tab.label[locale] ?? ''}
                      maxLength={20}
                      lang={locale}
                      dir={directionOf(locale)}
                      onChange={(e) =>
                        change(tab.key, { label: { ...tab.label, [locale]: e.target.value } })
                      }
                    />
                  ))}
                </div>
              </details>
            ) : null}
          </li>
        ))}
      </ol>
      <p role="status" className="sr-only">
        {moved}
      </p>
      {badCount ? <Notice kind="error">{t('count')}</Notice> : null}
      <SaveBar busy={busy} result={result} restored={restored} discard={discard} />
    </form>
  );
}
