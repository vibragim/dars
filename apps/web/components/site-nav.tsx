'use client';

import Link from '@/components/link';
import { usePathname } from 'next/navigation';
import { activeTab, inCabinet } from '@/lib/cabinet-nav';
import { pathOf, usePendingHref } from '@/lib/nav-pending';
import type { NavItem } from '@/server/site-config';
import { Icon } from './icons';

// Без style-атрибутов: строгая CSP их не пропускает. В БД от 2 до 5 вкладок.
const COLUMNS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  // пять подписей в равные доли на узком телефоне не входят: ширина — по подписи
  5: 'grid-cols-[repeat(5,auto)]',
};

type Tabs = { items: Array<NavItem & { match?: readonly string[] }>; label: string };

/**
 * Вкладки слушателя приходят из конструктора (nav_items), здесь только
 * отрисовка. В кабинете у команды — свои вкладки (cabinet).
 */
export function SiteNav({
  site,
  cabinet,
  place,
}: {
  site: Tabs;
  cabinet: Tabs | null;
  /** На телефоне вкладки внизу под пальцем, на компьютере — в шапке; видно всегда одни. */
  place: 'top' | 'bottom';
}) {
  const pathname = usePathname();
  const pending = usePendingHref();
  const { items, label } = inCabinet(pathname) && cabinet ? cabinet : site;
  const open = activeTab(items, pathname);
  // нажатая вкладка выделяется сразу, не дожидаясь страницы
  const current = (pending === null ? null : activeTab(items, pathOf(pending))) ?? open;
  if (place === 'top') {
    return (
      <nav aria-label={label} className="hidden self-stretch lg:block">
        <ul className="flex h-full gap-1">
          {items.map((item) => {
            const active = item.key === current;
            return (
              <li key={item.key}>
                <Link
                  href={item.href}
                  aria-current={item.key === open ? 'page' : undefined}
                  className={`flex h-full items-center border-y-[3px] border-t-transparent px-4 whitespace-nowrap hover:text-ink ${
                    active
                      ? 'border-b-accent font-semibold text-ink'
                      : 'border-b-transparent text-ink-2'
                  }`}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  }
  return (
    <nav
      aria-label={label}
      className="lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      <ul className={`mx-auto grid max-w-3xl ${COLUMNS[items.length] ?? COLUMNS[5]}`}>
        {items.map((item) => {
          const active = item.key === current;
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={item.key === open ? 'page' : undefined}
                // при шрифте 200 % подписи не налезают друг на друга: растут не больше ширины экрана
                className={`flex min-h-16 flex-col items-center justify-center gap-1 py-2 text-center short:min-h-11 short:flex-row short:py-0 ${
                  items.length > 4
                    ? 'px-[2px] text-[min(0.875rem,3.6vw)]'
                    : 'px-1 text-[min(0.875rem,3.9vw)]'
                }`}
              >
                <span
                  className={`grid h-[30px] w-[52px] short:w-9 place-items-center rounded-full ${
                    active ? 'bg-surface-2 text-accent' : 'text-ink-2'
                  }`}
                >
                  <Icon name={item.icon} />
                </span>
                <span className={active ? 'font-semibold text-ink' : 'text-ink-2'}>
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
