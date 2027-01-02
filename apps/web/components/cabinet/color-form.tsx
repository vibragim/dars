'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PALETTE_KEYS, PALETTES, type PaletteKey } from '@it/shared';
import { SitePreview } from './site-preview';
import { SaveBar, useSave } from './use-save';

function Swatch({ palette }: { palette: PaletteKey }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.style.setProperty('--accent', PALETTES[palette].light.accent);
  }, [palette]);
  return <span ref={ref} aria-hidden="true" className="size-10 shrink-0 rounded-full bg-accent" />;
}

/** Готовые палитры: контраст каждой проверен тестом, испортить чтение нельзя. */
export function ColorForm({
  initial,
  name,
  mark,
}: {
  initial: PaletteKey;
  name: string;
  mark: string;
}) {
  const t = useTranslations('cabinet.color');
  const [palette, setPalette] = useState(initial);
  const { busy, result, restored, discard, reset, save } = useSave(
    { palette: initial },
    { value: { palette }, restore: (v) => setPalette(v.palette) },
  );
  function submit(e: FormEvent) {
    e.preventDefault();
    void save({ palette });
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-3 font-semibold">{t('legend')}</legend>
        {PALETTE_KEYS.map((key) => (
          <label
            key={key}
            className="flex min-h-16 cursor-pointer items-center gap-4 rounded-2xl border border-line bg-surface p-4 has-checked:border-accent"
          >
            <input
              type="radio"
              name="palette"
              checked={palette === key}
              onChange={() => {
                reset();
                setPalette(key);
              }}
              className="size-5 accent-accent"
            />
            <Swatch palette={key} />
            <span className="min-w-0 flex-1 font-semibold wrap-anywhere">{t(key)}</span>
          </label>
        ))}
      </fieldset>
      <SitePreview name={name} mark={mark} palette={palette} />
      <SaveBar busy={busy} result={result} restored={restored} discard={discard} />
    </form>
  );
}
