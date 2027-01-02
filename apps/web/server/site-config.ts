import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { connection } from 'next/server';
import { cache } from 'react';
import {
  DEFAULT_NAV,
  NEUTRAL_SETTINGS,
  parseSiteSettings,
  schema,
  type SiteSettings,
} from '@it/db';
import { pickText, type Locale, type LocalizedText } from '@it/shared';
import { isReadyTab } from '@/lib/site-tabs';
import { getLocale } from './prefs';
import { db } from './services';

/**
 * Последние удачно прочитанные настройки. Если БД недоступна, сайт сохраняет
 * своё название и оформление, а не превращается в безымянный.
 */
let lastKnown: SiteSettings | undefined;

/** Настройки сайта: название, оформление, языки. Один запрос к БД на страницу. */
export const getSite = cache(async (): Promise<SiteSettings> => {
  await connection(); // настройки нужны при запросе, а не во время сборки
  try {
    const rows = await db().select().from(schema.siteSettings);
    lastKnown = parseSiteSettings(rows, (key) => console.error('site setting is invalid', key));
    return lastKnown;
  } catch (error) {
    console.error('site settings: using last known', (error as Error).name);
    return lastKnown ?? NEUTRAL_SETTINGS;
  }
});

/** Название, описание и приветствие на нужном языке. */
export async function getSiteText(
  locale: Locale,
): Promise<{ name: string; description: string; greeting: string | null }> {
  const site = await getSite();
  const main = site['site.locales'].default;
  return {
    name: pickText(site['site.name'], locale, main),
    description: pickText(site['site.description'], locale, main),
    greeting: pickText(site['site.greeting'], locale, main) || null,
  };
}

export type NavItem = {
  key: string;
  label: string;
  icon: string;
  href: string;
  /** Другие адреса раздела, где его вкладка тоже подсвечена. */
  match?: readonly string[];
};

/** Страницы раздела вне его адреса: ответ /q/12 — в «Вопросах», опрос и тест — в «Новостях». */
const NESTED: Readonly<Record<string, readonly string[]>> = {
  questions: ['/q'],
  news: ['/polls', '/tests'],
};

/**
 * Вкладки нижней панели из конструктора (nav_items). Если БД недоступна,
 * показываем стандартные вкладки, чтобы сайт не падал целиком.
 */
export const getNav = cache(async (locale: Locale): Promise<NavItem[]> => {
  const main = (await getSite())['site.locales'].default;
  const view = (r: (typeof DEFAULT_NAV)[number]): NavItem => ({
    key: r.key,
    label: pickText(r.label, locale, main),
    icon: r.icon,
    href: r.href,
    ...(Object.hasOwn(NESTED, r.key) ? { match: NESTED[r.key] } : {}),
  });
  try {
    const rows = await db()
      .select()
      .from(schema.navItems)
      .where(eq(schema.navItems.visible, true))
      .orderBy(asc(schema.navItems.position));
    return rows.filter((r) => isReadyTab(r.key)).map(view);
  } catch (error) {
    console.error('nav: falling back to defaults', (error as Error).name);
    return DEFAULT_NAV.filter((r) => isReadyTab(r.key)).map(view);
  }
});

/** Тексты интерфейса, изменённые в конструкторе. */
export const getUiOverrides = cache(async () => {
  try {
    return await db()
      .select({ key: schema.uiStrings.key, value: schema.uiStrings.value })
      .from(schema.uiStrings);
  } catch {
    return [];
  }
});

/** Язык слушателя и основной язык сайта — для выбора текста из jsonb-полей. */
export async function getTextContext(): Promise<{ locale: Locale; main: Locale }> {
  const [locale, site] = await Promise.all([getLocale(), getSite()]);
  return { locale, main: site['site.locales'].default };
}

/** Подпись вкладки из конструктора (например, «Лекции»). */
export async function getNavLabel(key: string, locale: Locale): Promise<string | null> {
  return (await getNav(locale)).find((n) => n.key === key)?.label ?? null;
}

/** С какой даты урок считается «новой серией»; null — бейдж выключен в настройках. */
export async function newEpisodeSince(): Promise<Date | null> {
  const days = (await getSite())['episodes.new_badge_days'];
  return days > 0 ? new Date(Date.now() - days * 86400_000) : null;
}

/** Блок Главной из конструктора; null — блок выключен или его нет. */
export const getHomeBlock = cache(
  async (
    type: (typeof schema.homeBlocks.$inferSelect)['type'],
  ): Promise<{ title: LocalizedText | null; itemLimit: number } | null> => {
    try {
      const [row] = await db()
        .select({ title: schema.homeBlocks.title, itemLimit: schema.homeBlocks.itemLimit })
        .from(schema.homeBlocks)
        .where(and(eq(schema.homeBlocks.type, type), eq(schema.homeBlocks.enabled, true)))
        .orderBy(asc(schema.homeBlocks.position))
        .limit(1);
      return row ?? null;
    } catch {
      return null;
    }
  },
);
