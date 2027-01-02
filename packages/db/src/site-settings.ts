import { z } from 'zod';
import { LOCALES, PALETTE_KEYS, type LocalizedText } from '@it/shared';

/**
 * Настройки сайта (таблица site_settings). Одна схема проверяет и профиль при
 * первом наполнении, и чтение из БД, поэтому в интерфейс попадает только
 * проверенное значение.
 */
const Text = (max: number) =>
  z
    .partialRecord(z.enum(LOCALES), z.string().trim().min(1).max(max))
    .refine((v) => Object.keys(v).length > 0, 'нужен текст хотя бы на одном языке');

const HttpsUrl = z.url({ protocol: /^https$/ }).max(500);

export const SETTING_SCHEMAS = {
  'site.name': Text(60),
  /** Вторая строка в шапке, например название на другом языке. */
  'site.subtitle': z.object({ text: z.string().min(1).max(60), lang: z.enum(LOCALES) }).nullable(),
  'site.description': Text(300),
  'site.greeting': Text(60).nullable(),
  'site.social': z.partialRecord(
    z.enum(['telegram', 'youtube', 'instagram', 'vk', 'rutube']),
    HttpsUrl,
  ),
  'site.palette': z.enum(PALETTE_KEYS),
  /**
   * Где лежат логотип и иконки: папка профиля в public (/site/имя) или логотип,
   * загруженный в кабинете (/media/brand/<uuid>, файлы в S3).
   */
  'site.assets': z.string().regex(/^\/(site\/[a-z0-9-]+|media\/brand\/[0-9a-f-]{36})$/),
  'site.locales': z
    .object({ enabled: z.array(z.enum(LOCALES)).min(1), default: z.enum(LOCALES) })
    .refine((v) => v.enabled.includes(v.default), 'основной язык должен быть включён'),
  /** Сколько дней урок считается «новой серией» (0 — не показывать). */
  'episodes.new_badge_days': z.number().int().min(0).max(60),
  /**
   * Приём вопросов (ADR 0018): открыт или закрыт; until — дата (в часовом поясе
   * сайта), с которой приём откроется сам. Число вопросов не ограничено.
   */
  'questions.intake': z.object({ open: z.boolean(), until: z.iso.date().nullable() }),
  /**
   * Кто отвечает за персональные данные слушателей (152-ФЗ). Пока не указан,
   * новые аккаунты не создаются (ADR 0030).
   */
  'site.operator': z
    .object({
      name: z.string().trim().min(3).max(200),
      address: z.string().trim().min(5).max(300),
      email: z.email().max(254),
      /** Номер в реестре операторов Роскомнадзора. */
      registry: z.string().trim().min(1).max(50).nullable(),
    })
    .nullable(),
  'site.time_zone': z.string().refine((zone) => {
    try {
      return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }));
    } catch {
      return false;
    }
  }, 'неизвестный часовой пояс'),
} as const;

export type SiteSettingKey = keyof typeof SETTING_SCHEMAS;
export type SiteSettings = { [K in SiteSettingKey]: z.infer<(typeof SETTING_SCHEMAS)[K]> };

/** Нейтральные значения: сайт открывается, даже если настройка не задана или испорчена. */
export const NEUTRAL_SETTINGS: SiteSettings = {
  'site.name': { ru: 'Лекции', ar: 'المحاضرات' } satisfies LocalizedText,
  'site.subtitle': null,
  'site.description': { ru: 'Лекции, вопросы и новости' },
  'site.greeting': null,
  'site.social': {},
  'site.palette': 'gold',
  'site.assets': '/site/demo',
  'site.locales': { enabled: ['ru'], default: 'ru' },
  'site.time_zone': 'Europe/Moscow',
  'episodes.new_badge_days': 7,
  'questions.intake': { open: true, until: null },
  'site.operator': null,
};

/** Собирает настройки из строк БД; неверное значение заменяется нейтральным и попадает в onInvalid. */
export function parseSiteSettings(
  rows: ReadonlyArray<{ key: string; value: unknown }>,
  onInvalid: (key: string) => void = () => {},
): SiteSettings {
  const result: Record<string, unknown> = { ...NEUTRAL_SETTINGS };
  for (const { key, value } of rows) {
    if (!Object.hasOwn(SETTING_SCHEMAS, key)) continue;
    const parsed = SETTING_SCHEMAS[key as SiteSettingKey].safeParse(value);
    if (parsed.success) result[key] = parsed.data;
    else onInvalid(key);
  }
  return result as SiteSettings;
}
