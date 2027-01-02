import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { directionOf, PALETTES } from '@it/shared';
import { SiteNav } from '@/components/site-nav';
import { Header } from '@/components/header';
import { NavProgress } from '@/components/nav-progress';
import { ProgressSync } from '@/components/progress-sync';
import { RegisterServiceWorker } from '@/components/register-sw';
import { formatLocale, publicMessages } from '@/i18n/messages';
import { CABINET_TABS, LECTURE_PAGES, tabAllowed } from '@/lib/cabinet-nav';
import { siteAssets } from '@/lib/site-assets';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { env } from '@/server/env';
import { getLocale, getTheme } from '@/server/prefs';
import { getNav, getSite, getSiteText } from '@/server/site-config';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const [site, { name, description }] = await Promise.all([getSite(), getSiteText(locale)]);
  const assets = siteAssets(site['site.assets']);
  return {
    metadataBase: new URL(env().APP_URL),
    openGraph: { siteName: name, locale, type: 'website' },
    title: { default: name, template: `%s · ${name}` },
    description,
    applicationName: name,
    appleWebApp: { capable: true, title: name, statusBarStyle: 'default' },
    icons: {
      icon: [assets.svg ? { url: assets.svg, type: 'image/svg+xml' } : { url: assets.mark }],
      apple: assets.apple,
    },
  };
}

export async function generateViewport(): Promise<Viewport> {
  const palette = PALETTES[(await getSite())['site.palette']];
  return {
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover',
    themeColor: [
      { media: '(prefers-color-scheme: light)', color: palette.light.bg },
      { media: '(prefers-color-scheme: dark)', color: palette.dark.bg },
    ],
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [site, locale, theme, messages, t] = await Promise.all([
    getSite(),
    getLocale(),
    getTheme(),
    getMessages(),
    getTranslations('app'),
  ]);
  const [nav, user] = await Promise.all([getNav(locale), currentUser().catch(() => null)]);
  const tc = await getTranslations('cabinet.nav');
  const own = CABINET_TABS.filter((c) => tabAllowed(c, (p) => isAllowed(user, p)));
  const cabinet = own.length > 0 ? own.map((c) => ({ ...c, label: tc(c.key) })) : null;
  const tabs = {
    site: {
      items: nav.map((n) => (n.key === 'lectures' ? { ...n, match: LECTURE_PAGES } : n)),
      label: t('mainNav'),
    },
    cabinet: cabinet && { items: cabinet, label: tc('label') },
  };
  return (
    <html
      lang={locale}
      dir={directionOf(locale)}
      data-palette={site['site.palette']}
      {...(theme === 'system' ? {} : { 'data-theme': theme })}
    >
      <body className="min-h-dvh bg-bg text-ink">
        <NextIntlClientProvider locale={formatLocale(locale)} messages={publicMessages(messages)}>
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-xl focus:bg-accent focus:px-4 focus:py-3 focus:text-on-accent"
          >
            {t('skipToContent')}
          </a>
          <NavProgress />
          <Header nav={<SiteNav place="top" {...tabs} />} cabinetHref={own[0]?.href ?? null} />
          {/* страница с пометкой data-wide занимает на компьютере всю ширину, тексты и формы — узкие */}
          <main
            id="main"
            className="mx-auto w-full max-w-3xl px-4 pt-4 pb-32 lg:pt-6 lg:pb-16 lg:has-[[data-wide]]:max-w-[76rem] lg:has-[[data-reading]]:max-w-[110rem] lg:has-[[data-reading]]:pb-4"
          >
            {children}
          </main>
          <SiteNav place="bottom" {...tabs} />
          <RegisterServiceWorker />
          <ProgressSync userId={user?.userId ?? null} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
