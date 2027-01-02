'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { PALETTES, type PaletteKey } from '@it/shared';

/** «Так увидят слушатели»: шапка, карточка и кнопка в выбранном оформлении. */
export function SitePreview({
  name,
  mark,
  palette,
}: {
  name: string;
  mark: string;
  palette: PaletteKey;
}) {
  const t = useTranslations('cabinet.preview');
  const ref = useRef<HTMLDivElement>(null);
  // строгая CSP не пропускает style-атрибуты с сервера, поэтому цвета ставим из кода
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
    for (const [token, color] of Object.entries(PALETTES[palette][dark ? 'dark' : 'light'])) {
      el.style.setProperty(`--${token}`, color);
    }
  }, [palette]);
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2">
      <h2 className="font-semibold">{t('title')}</h2>
      <div
        ref={ref}
        className="flex flex-col gap-4 overflow-hidden rounded-3xl border border-line bg-bg pb-4 text-ink"
      >
        <div className="flex h-16 items-center gap-3 border-b border-line px-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={mark} alt="" width={40} height={40} className="size-10 shrink-0 rounded-xl" />
          <span className="truncate font-serif text-lg font-bold text-accent">
            <bdi>{name || t('noName')}</bdi>
          </span>
        </div>
        <div className="mx-4 rounded-2xl border border-line bg-surface p-4">
          <p className="font-semibold">{t('lesson')}</p>
          <p className="text-sm text-ink-2">{t('lessonHint')}</p>
        </div>
        <span
          aria-hidden="true"
          className="mx-4 grid min-h-12 place-items-center rounded-2xl bg-accent font-semibold text-on-accent"
        >
          {t('button')}
        </span>
      </div>
    </section>
  );
}
