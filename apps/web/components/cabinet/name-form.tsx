'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  directionOf,
  LOCALE_NAMES,
  pickText,
  type Locale,
  type LocalizedText,
  type PaletteKey,
} from '@it/shared';
import { Field } from '@/components/auth/ui';
import { SitePreview } from './site-preview';
import { SaveBar, useSave } from './use-save';

type Texts = { name: LocalizedText; description: LocalizedText; greeting: LocalizedText };
const FIELDS = [
  { key: 'name', max: 60 },
  { key: 'description', max: 300 },
  { key: 'greeting', max: 60 },
] as const;

/** Название, описание и приветствие: сначала на основном языке, остальные — по желанию. */
export function NameForm({
  initial,
  main,
  others,
  mark,
  palette,
}: {
  initial: Texts;
  main: Locale;
  others: Locale[];
  mark: string;
  palette: PaletteKey;
}) {
  const t = useTranslations('cabinet.name');
  const [texts, setTexts] = useState(initial);
  const { busy, result, restored, discard, reset, save } = useSave(initial, {
    value: texts,
    restore: setTexts,
  });

  const fields = (locale: Locale) =>
    FIELDS.map(({ key, max }) => (
      <Field
        key={key}
        label={t(key)}
        {...(locale === main ? { hint: t(`${key}Hint`) } : {})}
        value={texts[key][locale] ?? ''}
        maxLength={max}
        required={locale === main && key !== 'greeting'}
        lang={locale}
        dir={directionOf(locale)}
        onChange={(e) => {
          reset();
          const value = e.target.value;
          setTexts((prev) => ({ ...prev, [key]: { ...prev[key], [locale]: value } }));
        }}
      />
    ));

  // переименовали сайт, а перевод остался от прежнего названия: слушатель увидит старое имя
  const stale =
    texts.name[main] === initial.name[main]
      ? []
      : others.filter((l) => texts.name[l] && texts.name[l] === initial.name[l]);

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(texts);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      {fields(main)}
      {stale.length > 0 ? (
        <p role="status" className="rounded-2xl border border-line bg-surface-2 p-4 text-sm">
          {t('stale', { languages: stale.map((l) => LOCALE_NAMES[l]).join(', ') })}
        </p>
      ) : null}
      {others.map((locale) => (
        <details key={locale} className="rounded-2xl border border-line bg-surface p-4">
          <summary className="min-h-11 py-2 cursor-pointer font-semibold">
            {t('otherLanguage', { language: LOCALE_NAMES[locale] })}
          </summary>
          <div className="mt-4 flex flex-col gap-4">{fields(locale)}</div>
        </details>
      ))}
      <SitePreview name={pickText(texts.name, main, main).trim()} mark={mark} palette={palette} />
      <SaveBar busy={busy} result={result} restored={restored} discard={discard} />
    </form>
  );
}
