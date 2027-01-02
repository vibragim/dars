import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { LOCALES } from '@it/shared';
import { NEUTRAL_SETTINGS, SETTING_SCHEMAS, type SiteSettings } from '../site-settings';
import { loadChannel, type ChannelData } from './channel';
import { DEFAULT_FEATURE_FLAGS } from './defaults';

export const PROFILES_DIR = fileURLToPath(new URL('../../../../profiles', import.meta.url));

const FEATURE_KEYS = DEFAULT_FEATURE_FLAGS.map((f) => f.key);

/** profiles/<имя>/profile.json — чем этот сайт отличается от других. */
const ProfileSchema = z
  .strictObject({
    name: SETTING_SCHEMAS['site.name'],
    subtitle: SETTING_SCHEMAS['site.subtitle'].default(null),
    description: SETTING_SCHEMAS['site.description'],
    greeting: SETTING_SCHEMAS['site.greeting'].default(null),
    social: SETTING_SCHEMAS['site.social'].default({}),
    palette: SETTING_SCHEMAS['site.palette'],
    assets: SETTING_SCHEMAS['site.assets'],
    locales: SETTING_SCHEMAS['site.locales'],
    timeZone: SETTING_SCHEMAS['site.time_zone'],
    features: z.partialRecord(z.enum(FEATURE_KEYS), z.boolean()).default({}),
    channel: z
      .strictObject({
        file: z.string().regex(/^[a-z0-9-]+\.json$/),
        titleLocale: z.enum(LOCALES),
        languages: z.array(z.string().regex(/^[a-z]{2,3}$/)),
      })
      .optional(),
  })
  .refine((p) => Boolean(p.name[p.locales.default] && p.description[p.locales.default]), {
    message: 'название и описание нужны на основном языке сайта',
  });

export type SiteProfile = {
  key: string;
  settings: SiteSettings;
  features: Partial<Record<string, boolean>>;
  channel: { data: ChannelData; titleLocale: (typeof LOCALES)[number]; languages: string[] } | null;
};

export async function listProfiles(dir = PROFILES_DIR): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

export async function loadProfile(
  key: string | undefined,
  dir = PROFILES_DIR,
): Promise<SiteProfile> {
  const available = await listProfiles(dir);
  if (!key || !available.includes(key)) {
    throw new Error(
      `SITE_PROFILE: ${key ? `профиля «${key}» нет` : 'не задан'}. Доступны: ${available.join(', ')}`,
    );
  }
  const p = ProfileSchema.parse(JSON.parse(await readFile(join(dir, key, 'profile.json'), 'utf8')));
  return {
    key,
    settings: {
      'site.name': p.name,
      'site.subtitle': p.subtitle,
      'site.description': p.description,
      'site.greeting': p.greeting,
      'site.social': p.social,
      'site.palette': p.palette,
      'site.assets': p.assets,
      'site.locales': p.locales,
      'site.time_zone': p.timeZone,
      // техническая настройка, одинаковая для всех; меняется в конструкторе
      'episodes.new_badge_days': NEUTRAL_SETTINGS['episodes.new_badge_days'],
      'questions.intake': NEUTRAL_SETTINGS['questions.intake'],
      // заполняет сам лектор в кабинете: личные данные в репозитории не держим
      'site.operator': NEUTRAL_SETTINGS['site.operator'],
    },
    features: p.features,
    channel: p.channel
      ? {
          data: await loadChannel(join(dir, key, p.channel.file)),
          titleLocale: p.channel.titleLocale,
          languages: p.channel.languages,
        }
      : null,
  };
}
