'use client';

import { useSyncExternalStore } from 'react';
import './globals.css';

/**
 * Сломалась сама оболочка сайта: ни настроек, ни переводов уже нет, поэтому
 * текст здесь — единственный во всём проекте не из словаря. Выбранный язык тоже
 * неизвестен (он в cookie только для сервера), поэтому смотрим на язык браузера.
 */
const TEXT = {
  ru: {
    dir: 'ltr',
    title: 'Не получилось загрузить',
    text: 'На сайте временный сбой. Подождите минуту и попробуйте ещё раз.',
    retry: 'Попробовать ещё раз',
  },
  ar: {
    dir: 'rtl',
    title: 'تعذّر التحميل',
    text: 'في الموقع خلل مؤقت. انتظر دقيقة وحاول مجددًا.',
    retry: 'حاول مجددًا',
  },
} as const;

const never = () => () => {};
const browserLocale = () => (navigator.language.toLowerCase().startsWith('ar') ? 'ar' : 'ru');

export default function GlobalError() {
  const locale = useSyncExternalStore(never, browserLocale, () => 'ru' as const);
  const t = TEXT[locale];
  return (
    <html lang={locale} dir={t.dir} data-palette="gold">
      <body className="min-h-dvh bg-bg text-ink">
        <title>{t.title}</title>
        <main className="mx-auto flex w-full max-w-xl flex-col items-start gap-4 px-4 py-16">
          <h1 className="font-serif text-3xl font-bold">{t.title}</h1>
          <p className="text-ink-2">{t.text}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-12 rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
          >
            {t.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
