import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LOCALE_NAMES } from '@it/shared';
import { NoAccess, Row, Screen, Soon } from '@/components/cabinet/parts';
import { isReadyTab } from '@/lib/site-tabs';
import { SOCIAL, SOCIAL_KEYS } from '@/lib/social';
import { isAllowed } from '@/server/auth/authorize';
import { siteEditor, siteUpdates, youtubeKey, youtubeSync } from '@/server/services';
import { getSite, getSiteText, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.settings'))('title'), robots: { index: false } };
}

/** Настройки сайта: под каждой строкой видно, что стоит сейчас. */
export default async function SettingsPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet.settings');
  if (!user || !isAllowed(user, 'site.configure')) return <NoAccess title={t('title')} />;
  const { locale } = await getTextContext();
  const tc = await getTranslations('cabinet.color');
  const [site, { name }, tabs, rules, key, update] = await Promise.all([
    getSite(),
    getSiteText(locale),
    siteEditor().tabs(),
    youtubeSync().rules(),
    youtubeKey().source(),
    isAllowed(user, 'settings.manage') ? siteUpdates().get() : null,
  ]);
  const social = SOCIAL_KEYS.filter((k) => site['site.social'][k]);
  const groups = [
    {
      title: t('look'),
      rows: [
        { icon: 'image', href: '/studio/settings/name', title: t('name'), hint: name },
        {
          icon: 'palette',
          href: '/studio/settings/color',
          title: t('color'),
          hint: tc(site['site.palette']),
        },
        {
          icon: 'tabs',
          href: '/studio/settings/tabs',
          title: t('tabs'),
          hint: t('tabsCount', {
            count: tabs.filter((tab) => tab.visible && isReadyTab(tab.key)).length,
          }),
        },
        {
          icon: 'language',
          href: '/studio/settings/languages',
          title: t('languages'),
          hint: site['site.locales'].enabled.map((l) => LOCALE_NAMES[l]).join(', '),
        },
      ],
    },
    {
      title: t('sources'),
      rows: [
        {
          icon: 'play',
          href: '/studio/youtube',
          title: t('youtube'),
          hint:
            rules.length > 0
              ? t('youtubeCount', { count: rules.length })
              : t(key ? 'youtubeKey' : 'youtubeNone'),
        },
        {
          icon: 'share',
          href: '/studio/settings/social',
          title: t('social'),
          hint: social.length ? social.map((k) => SOCIAL[k].name).join(', ') : t('socialNone'),
        },
      ],
    },
    {
      title: t('people'),
      rows: [
        {
          icon: 'user',
          href: '/studio/settings/privacy',
          title: t('operator'),
          hint: site['site.operator']?.name ?? t('operatorNone'),
        },
      ],
    },
    {
      title: t('mine'),
      rows: [{ icon: 'user', href: '/me', title: t('account'), hint: t('accountHint') }],
    },
    {
      title: t('safety'),
      rows: [
        // где сервер обновлениями не занимается (показ, разработка), нажимать нечего
        ...(update && update.server !== 'off'
          ? [
              {
                icon: 'download',
                href: '/studio/settings/updates',
                title: t('updates'),
                hint: t(
                  update.running
                    ? 'updatesRunning'
                    : update.problem
                      ? 'updatesProblem'
                      : update.available
                        ? 'updatesAvailable'
                        : 'updatesLatest',
                ),
              },
            ]
          : []),
        {
          icon: 'history',
          href: '/studio/settings/history',
          title: t('history'),
          hint: t('historyHint'),
        },
      ],
    },
  ];
  return (
    <Screen title={t('title')}>
      {groups.map((g) => (
        <section key={g.title} className="flex flex-col gap-3">
          <h2 className="font-serif text-xl font-bold">{g.title}</h2>
          <ul className="flex flex-col gap-3">
            {g.rows.map((r) => (
              <li key={r.href}>
                <Row {...r} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      <Soon items={[t('soonTelegram'), t('soonHelpers')]} />
    </Screen>
  );
}
