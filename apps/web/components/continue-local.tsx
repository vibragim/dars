'use client';

import Link from '@/components/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { pickText, type Locale } from '@it/shared';
import { setContinued } from '@/lib/continued';
import { formatDuration } from '@/lib/format';
import { readAll } from '@/lib/progress-store';
import type { ResumeCard } from '@/server/library';
import { Cover } from './cover';
import { ProgressMark } from './progress-mark';

/**
 * «Продолжить» для гостя: позиции хранятся на этом устройстве. Сервер по этой
 * истории находит, где человек остановился в каждом цикле (см. resumeFrom).
 * История уходит в теле POST-запроса: в адресе она попала бы в журналы сервера.
 * Под карточками — подсказка войти: со входом место сохраняется на всех устройствах.
 */
export function ContinueLocal({
  title,
  locale,
  main,
}: {
  title: string;
  locale: Locale;
  main: Locale;
}) {
  const t = useTranslations('lectures');
  const [items, setItems] = useState<ResumeCard[]>([]);
  useEffect(() => {
    // на устройстве до 300 записей (progress-store) — отправляем все значимые
    const history = Object.entries(readAll())
      .filter(([, v]) => v.c || v.p >= 10)
      .sort((a, b) => b[1].t - a[1].t)
      .slice(0, 300)
      .map(([slug, v]) => ({ slug, done: v.c }));
    if (history.length === 0) return;
    const controller = new AbortController();
    fetch('/api/library/continue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ history }),
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then((r) => r.json())
      .then((data: { items?: ResumeCard[] }) => {
        const found = data.items ?? [];
        setItems(found);
        setContinued(found.map((i) => i.slug));
      })
      .catch(() => {});
    return () => {
      controller.abort();
      setContinued([]);
    };
  }, []);

  if (items.length === 0) return null;
  return (
    <section aria-labelledby="continue" className="flex flex-col gap-4">
      <h2 id="continue" className="font-serif text-xl font-bold">
        {title}
      </h2>
      <ol className="flex flex-col gap-4">
        {items.map((item) => (
          <li key={item.slug}>
            <Link
              href={`/l/${item.slug}${item.collection ? `?list=${item.collection.slug}` : ''}`}
              className="group grid grid-cols-[min(8.5rem,36vw)_1fr] items-start gap-3 rounded-2xl"
            >
              <Cover
                src={item.cover}
                badge={formatDuration(item.durationSec)}
                audio={item.format === 'audio'}
              />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="line-clamp-3 font-semibold leading-snug group-hover:underline">
                  <bdi>{pickText(item.title, locale, main)}</bdi>
                </span>
                {item.format === 'audio' ? (
                  <span className="text-sm text-ink-2">{t('audio')}</span>
                ) : null}
                {item.collection ? (
                  <span className="line-clamp-1 text-sm text-ink-2">
                    <bdi>{pickText(item.collection.title, locale, main)}</bdi>
                  </span>
                ) : null}
                <ProgressMark slug={item.slug} initial={null} local />
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <p className="text-sm text-ink-2">
        {t.rich('continueSignIn', {
          link: (chunks) => (
            <Link href="/auth/login" className="text-accent underline underline-offset-4">
              {chunks}
            </Link>
          ),
        })}
      </p>
    </section>
  );
}
