import type { ReactNode } from 'react';
import Link from '@/components/link';
import { directionOf } from '@it/shared';
import { siteAssets } from '@/lib/site-assets';
import { getLocale } from '@/server/prefs';
import { getSite, getSiteText } from '@/server/site-config';
import { HeaderLinks } from './header-links';

/** nav — вкладки для компьютера: на телефоне они внизу экрана. cabinetHref — кабинет, null у слушателя. */
export async function Header({ nav, cabinetHref }: { nav: ReactNode; cabinetHref: string | null }) {
  const [site, { name }] = await Promise.all([getSite(), getLocale().then(getSiteText)]);
  const subtitle = site['site.subtitle'];
  return (
    <header className="sticky short:static top-0 z-30 border-b border-line bg-bg/95 pt-[env(safe-area-inset-top)] backdrop-blur">
      <div className="mx-auto flex h-16 short:h-12 max-w-3xl items-center gap-2 px-4 max-[359px]:gap-1 lg:max-w-[76rem]">
        <Link
          href="/"
          className={`flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl ${cabinetHref ? 'max-[389px]:gap-2' : 'max-[359px]:gap-2'}`}
        >
          {/* SVG не нужна оптимизация; next/image добавил бы style-атрибут, который режет CSP. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={siteAssets(site['site.assets']).mark}
            alt=""
            width={40}
            height={40}
            className={`size-10 shrink-0 rounded-xl ${cabinetHref ? 'max-[359px]:size-8' : ''}`}
          />
          <span className="min-w-0 leading-tight">
            {/* у команды в шапке на значок больше: на узком телефоне название чуть мельче */}
            <span
              className={`block truncate font-serif text-lg font-bold text-accent ${cabinetHref ? 'max-[359px]:text-sm' : 'max-[359px]:text-base'}`}
            >
              {name}
            </span>
            {subtitle && subtitle.text !== name ? (
              <span
                className={`block truncate text-sm text-ink-2 ${subtitle.lang === 'ar' ? 'ar' : ''}`}
                lang={subtitle.lang}
                dir={directionOf(subtitle.lang)}
              >
                {subtitle.text}
              </span>
            ) : null}
          </span>
        </Link>
        {nav}
        <HeaderLinks cabinetHref={cabinetHref} />
      </div>
    </header>
  );
}
