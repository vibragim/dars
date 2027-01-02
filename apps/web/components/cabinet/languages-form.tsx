'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { LOCALE_NAMES, LOCALES, type Locale } from '@it/shared';
import { SaveBar, useSave } from './use-save';

export function LanguagesForm({ initial, main }: { initial: Locale[]; main: Locale }) {
  const t = useTranslations('cabinet.languages');
  const [enabled, setEnabled] = useState(initial);
  const { busy, result, restored, discard, reset, save } = useSave(
    { locales: initial },
    { value: { locales: enabled }, restore: (v) => setEnabled(v.locales) },
  );
  function submit(e: FormEvent) {
    e.preventDefault();
    void save({ locales: enabled });
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-3 font-semibold">{t('legend')}</legend>
        {LOCALES.map((locale) => (
          <label
            key={locale}
            className="flex min-h-14 cursor-pointer items-center gap-4 rounded-2xl border border-line bg-surface p-4"
          >
            <input
              type="checkbox"
              checked={enabled.includes(locale)}
              disabled={locale === main}
              onChange={(e) => {
                reset();
                const on = e.target.checked;
                setEnabled((prev) => LOCALES.filter((l) => (l === locale ? on : prev.includes(l))));
              }}
              className="size-5 accent-accent"
            />
            <span className="flex flex-col">
              <span className="font-semibold" lang={locale}>
                {LOCALE_NAMES[locale]}
              </span>
              {locale === main ? (
                <span className="text-sm text-ink-2">{t('main')}</span>
              ) : (
                <span className="text-sm text-ink-2">{t(`note.${locale}`)}</span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <SaveBar busy={busy} result={result} restored={restored} discard={discard} />
    </form>
  );
}
