'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { pathOf, usePendingHref } from '@/lib/nav-pending';
import Link from './link';

/**
 * Разделы «Лекций». Полоса не перерисовывается при переходе (она в layout),
 * поэтому не прыгает, а нажатый раздел выделяется сразу, не дожидаясь страницы.
 */
export function SectionTabs({
  label,
  root,
  sections,
}: {
  label: string;
  /** Адрес вкладки: он же открывает первый раздел. */
  root: string;
  sections: Array<{ key: string; label: string }>;
}) {
  const pathname = usePathname();
  const pending = usePendingHref();
  const row = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const keyOf = (path: string) =>
    path === root
      ? sections[0]?.key
      : sections.find((s) => path === `${root}/${encodeURIComponent(s.key)}`)?.key;
  const open = keyOf(pathname);
  const active = (pending === null ? undefined : keyOf(pathOf(pending))) ?? open;

  // выбранный раздел за краем полосы — подвинуть полосу; сама страница не прыгает
  useEffect(() => {
    const nav = row.current;
    const current = nav?.querySelector<HTMLElement>('[data-active]');
    if (!nav || !current) return;
    const r = nav.getBoundingClientRect();
    const c = current.getBoundingClientRect();
    const calm = !shown.current || matchMedia('(prefers-reduced-motion: reduce)').matches;
    shown.current = true;
    nav.scrollBy({
      left: c.left + c.width / 2 - (r.left + r.width / 2),
      behavior: calm ? 'instant' : 'smooth',
    });
  }, [active]);

  return (
    <nav ref={row} aria-label={label} className="-mx-4 overflow-x-auto px-4">
      <ul className="flex gap-1.5 pb-1 sm:gap-2">
        {sections.map((s, i) => (
          // на телефоне разделы делят ширину поровну, чтобы последний не прятался за краем
          <li key={s.key} className="shrink-0 grow sm:grow-0">
            <Link
              href={i === 0 ? root : `${root}/${encodeURIComponent(s.key)}`}
              aria-current={s.key === open ? 'page' : undefined}
              data-active={s.key === active ? '' : undefined}
              className={`flex min-h-12 items-center justify-center rounded-full border px-2.5 text-[0.9375rem] font-semibold sm:px-5 sm:text-[1em] ${
                s.key === active
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-line bg-surface text-ink hover:border-accent'
              }`}
            >
              {s.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
