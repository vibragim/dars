'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { inCabinet } from '@/lib/cabinet-nav';
import { Icon } from './icons';
import Link from './link';

const CLS =
  'flex size-11 items-center justify-center rounded-full hover:bg-surface-2 aria-[current=page]:bg-surface-2 aria-[current=page]:text-accent lg:size-12';

/** Значки справа в шапке. Команде — ещё и переход «кабинет ↔ сайт» с любой страницы:
 * cabinetHref — первая вкладка кабинета, которая есть у человека. */
export function HeaderLinks({ cabinetHref }: { cabinetHref: string | null }) {
  const t = useTranslations('app');
  const pathname = usePathname();
  const cabinet = inCabinet(pathname);
  const current = (path: string) =>
    pathname === path || pathname.startsWith(`${path}/`) ? ('page' as const) : undefined;
  return (
    <div
      className={`flex items-center max-[359px]:gap-0 lg:justify-end lg:gap-2 ${cabinet ? 'min-[71rem]:flex-1' : 'lg:flex-1'}`}
    >
      {cabinetHref ? (
        <Link
          href={cabinet ? '/' : cabinetHref}
          // в кабинете пять вкладок: до 71rem подпись не помещается рядом с ними, остаётся значок
          className={`flex size-11 items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap text-accent hover:bg-surface-2 ${
            cabinet ? 'lg:size-12 min-[71rem]:w-auto min-[71rem]:px-4' : 'lg:h-12 lg:w-auto lg:px-4'
          }`}
        >
          <Icon name={cabinet ? 'eye' : 'pencil'} />
          <span className={cabinet ? 'max-[71rem]:sr-only' : 'max-lg:sr-only'}>
            {t(cabinet ? 'toSite' : 'toCabinet')}
          </span>
        </Link>
      ) : null}
      <Link
        href="/search"
        aria-current={current('/search')}
        // в кабинете на телефоне место нужнее названию: поиск там свой, в «Материалах»
        className={`${CLS} ${cabinet && cabinetHref ? 'max-lg:hidden' : ''}`}
        aria-label={t('search')}
      >
        <Icon name="search" />
      </Link>
      <Link href="/me" aria-current={current('/me')} className={CLS} aria-label={t('profile')}>
        <Icon name="user" />
      </Link>
    </div>
  );
}
