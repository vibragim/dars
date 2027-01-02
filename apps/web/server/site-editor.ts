import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { parseSiteSettings, schema, SETTING_SCHEMAS, type Database } from '@it/db';
import type { SiteSettings } from '@it/db';
import { hasVisible, wellFormed } from '@it/shared';
import type { Locale, LocalizedText, PaletteKey } from '@it/shared';
import { cleanSocial } from '@/lib/social';
import { isReadyTab } from '@/lib/site-tabs';
import { audit } from './audit';

const { siteSettings, navItems, configVersions } = schema;

/**
 * Настройки сайта из кабинета: название, оформление, языки, соцсети и вкладки.
 * Каждое сохранение оставляет снимок в config_versions, к любому можно
 * вернуться. Права (site.configure) проверяет вызывающий код.
 */

/** Что меняется в кабинете и входит в снимок. Ключи сервисов сюда не попадают. */
const EDITABLE = [
  'site.name',
  'site.description',
  'site.greeting',
  'site.palette',
  'site.assets',
  'site.locales',
  'site.social',
] as const;
type EditableKey = (typeof EDITABLE)[number];

export type NavPatch = Array<{ key: string; label: LocalizedText; visible: boolean }>;
export type SitePatch = {
  name?: LocalizedText | undefined;
  description?: LocalizedText | undefined;
  greeting?: LocalizedText | null | undefined;
  palette?: PaletteKey | undefined;
  assets?: string | undefined;
  /** Включённые языки; основной язык в кабинете не меняется. */
  locales?: Locale[] | undefined;
  social?: SiteSettings['site.social'] | undefined;
  nav?: NavPatch | undefined;
};
export type SiteChange = keyof SitePatch;
/** Что было на странице, когда её открыли: в том же виде, что и правка. */
export type SiteBase = SitePatch;
export type SiteEditError =
  | 'invalid'
  | 'main_text_required'
  | 'main_locale_required'
  | 'bad_social'
  | 'tab_label_required'
  | 'tabs_count'
  | 'tabs_changed'
  | 'changed_elsewhere';

type NavRow = { key: string; label: LocalizedText; visible: boolean; position: number };
type Snapshot = {
  /** Чего в settings нет, того не было и в базе. */
  settings: Partial<Record<EditableKey, unknown>>;
  nav: NavRow[];
  changed: SiteChange[];
};

/** Общие профили: сайт с ними лектор ещё не назвал и не оформил. */
const NEUTRAL_PROFILES = ['demo', 'start'];
const ENTITY = 'site';
const LABEL_MAX = 20;
const VERSIONS_SHOWN = 20;

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Reader = Pick<Database, 'select'>;

const PATCH_KEY: Record<Exclude<SiteChange, 'nav'>, EditableKey> = {
  name: 'site.name',
  description: 'site.description',
  greeting: 'site.greeting',
  palette: 'site.palette',
  assets: 'site.assets',
  locales: 'site.locales',
  social: 'site.social',
};

/** jsonb не хранит порядок ключей, поэтому сравниваем с ключами по алфавиту. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

/** Пробелы по краям убраны, пустые (и состоящие из невидимых знаков) языки выброшены. */
function cleanText(text: LocalizedText): LocalizedText {
  return Object.fromEntries(
    Object.entries(text).flatMap(([l, v]) =>
      v && hasVisible(v) ? [[l, wellFormed(v).trim()]] : [],
    ),
  );
}

/** Пустое и отсутствующее приветствие (или описание) — одно и то же. */
function comparable(change: SiteChange, value: unknown): string {
  if (change === 'name' || change === 'description' || change === 'greeting') {
    return canonical(cleanText((value ?? {}) as LocalizedText));
  }
  if (change === 'locales') return canonical([...((value ?? []) as string[])].sort());
  if (change === 'nav') {
    return canonical(
      ((value ?? []) as NavPatch).map((n) => ({
        key: n.key,
        label: cleanText(n.label),
        visible: n.visible,
      })),
    );
  }
  return canonical(value ?? null);
}

/**
 * Моё поверх чужого: из моего берётся только то, что я менял (по языкам, по
 * соцсетям, по вкладкам), в остальном остаётся то, что сейчас на сайте.
 */
function keepMine(change: SiteChange, mine: unknown, was: unknown, now: unknown): unknown {
  if (change === 'nav') {
    const before = new Map((was as NavPatch).map((n) => [n.key, n]));
    const current = new Map((now as NavPatch).map((n) => [n.key, n]));
    const merged = (mine as NavPatch).map((n) => {
      const [old, live] = [before.get(n.key), current.get(n.key)];
      if (!old || !live) return n;
      return {
        key: n.key,
        label: keepMine('name', n.label, old.label, live.label) as LocalizedText,
        visible: n.visible === old.visible ? live.visible : n.visible,
      };
    });
    const order = (list: NavPatch) => list.map((n) => n.key).join();
    if (order(mine as NavPatch) !== order(was as NavPatch)) return merged;
    const place = [...current.keys()];
    return merged.sort((a, b) => place.indexOf(a.key) - place.indexOf(b.key));
  }
  const fields = (v: unknown) => (v ?? {}) as Record<string, unknown>;
  if ([mine, was, now].some((v) => Array.isArray(v) || typeof fields(v) !== 'object')) return mine;
  const [m, w, n] = [fields(mine), fields(was), fields(now)];
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(m), ...Object.keys(n)])) {
    // пустое поле и поле, которого не было, — одно и то же
    const value = (m[key] || undefined) === (w[key] || undefined) ? n[key] : m[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function readSnapshot(r: Reader): Promise<Omit<Snapshot, 'changed'>> {
  const rows = await r
    .select({ key: siteSettings.key, value: siteSettings.value })
    .from(siteSettings)
    .where(inArray(siteSettings.key, [...EDITABLE]));
  const nav = await r
    .select({
      key: navItems.key,
      label: navItems.label,
      visible: navItems.visible,
      position: navItems.position,
    })
    .from(navItems)
    .orderBy(asc(navItems.position), asc(navItems.key));
  return { settings: Object.fromEntries(rows.map((s) => [s.key, s.value])), nav };
}

export function createSiteEditor(db: Database) {
  /** Одно изменение настроек за раз: иначе снимок мог бы смешать две правки. */
  const lock = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('site-config'))`);

  async function writeSetting(tx: Tx, key: EditableKey, value: unknown) {
    if (value === null || value === undefined) {
      await tx.delete(siteSettings).where(eq(siteSettings.key, key));
      return;
    }
    await tx
      .insert(siteSettings)
      .values({ key, value })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
  }

  async function writeNav(tx: Tx, rows: NavRow[]) {
    for (const { key, ...set } of rows) {
      await tx.update(navItems).set(set).where(eq(navItems.key, key));
    }
  }

  async function record(tx: Tx, actorId: string, snapshot: Snapshot) {
    const [row] = await tx
      .insert(configVersions)
      .values({
        entity: ENTITY,
        data: snapshot,
        status: 'published',
        createdBy: actorId,
        // время вставки, а не начала транзакции: снимки одной транзакции идут по порядку
        createdAt: sql`clock_timestamp()`,
        publishedAt: sql`clock_timestamp()`,
      })
      .returning({ id: configVersions.id });
    return row!.id;
  }

  /**
   * Что лектор уже настроил — для шагов на экране «Сегодня». Сайт со своим
   * профилем (не общим начальным) назван и оформлен ещё при установке.
   */
  async function configuredIn(
    r: Pick<Database, 'select' | '$count'>,
  ): Promise<{ name: boolean; palette: boolean }> {
    const [profile] = await r
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, 'site.profile'));
    if (profile && !NEUTRAL_PROFILES.includes(String(profile.value)))
      return { name: true, palette: true };
    const touched = (change: SiteChange) =>
      r.$count(
        configVersions,
        and(
          eq(configVersions.entity, ENTITY),
          sql`${configVersions.data} -> 'changed' @> ${JSON.stringify([change])}::jsonb`,
        ),
      );
    const [name, palette] = await Promise.all([touched('name'), touched('palette')]);
    return { name: name > 0, palette: palette > 0 };
  }

  /** Перед первой правкой сохраняем то, что было: иначе к началу не вернуться. */
  async function ensureBaseline(tx: Tx, actorId: string, before: Omit<Snapshot, 'changed'>) {
    const n = await tx.$count(configVersions, eq(configVersions.entity, ENTITY));
    if (n === 0) await record(tx, actorId, { ...before, changed: [] });
  }

  return {
    async tabs(): Promise<
      Array<{ key: string; label: LocalizedText; visible: boolean; isDefault: boolean }>
    > {
      return db
        .select({
          key: navItems.key,
          label: navItems.label,
          visible: navItems.visible,
          isDefault: navItems.isDefault,
        })
        .from(navItems)
        .orderBy(asc(navItems.position), asc(navItems.key));
    },

    async save(
      actorId: string,
      input: SitePatch,
      base: SiteBase = {},
      /** Человек видел, что поле изменил кто-то другой, и выбрал своё. */
      force = false,
    ): Promise<{ ok: true; changed: SiteChange[] } | { ok: false; error: SiteEditError }> {
      return db.transaction(async (tx) => {
        await lock(tx);
        const before = await readSnapshot(tx);
        const site = parseSiteSettings(
          Object.entries(before.settings).map(([key, value]) => ({ key, value })),
        );
        const main = site['site.locales'].default;
        const next: Array<{ change: SiteChange; key: EditableKey; value: unknown }> = [];

        // не затираем чужую правку: поле, которое человек не трогал, не пишем, а
        // если то же поле успел изменить кто-то другой — спрашиваем
        const current: SitePatch = {
          name: site['site.name'],
          description: site['site.description'],
          greeting: site['site.greeting'] ?? null,
          palette: site['site.palette'],
          locales: site['site.locales'].enabled,
          social: site['site.social'],
          nav: before.nav,
        };
        const patch: SitePatch = { ...input };
        for (const change of Object.keys(base) as SiteChange[]) {
          if (base[change] === undefined || input[change] === undefined) continue;
          if (!(change in current)) continue;
          const was = comparable(change, base[change]);
          const mine = comparable(change, input[change]);
          const now = comparable(change, current[change]);
          if (mine === was) delete patch[change];
          else if (now !== was && now !== mine) {
            if (force) {
              Object.assign(patch, {
                [change]: keepMine(change, input[change], base[change], current[change]),
              });
              continue;
            }
            return { ok: false, error: 'changed_elsewhere' } as const;
          }
        }

        for (const change of Object.keys(PATCH_KEY) as Array<keyof typeof PATCH_KEY>) {
          let value: unknown = patch[change];
          if (value === undefined) continue;
          const key = PATCH_KEY[change];
          if (change === 'name' || change === 'description' || change === 'greeting') {
            const text = cleanText((value ?? {}) as LocalizedText);
            // пустое приветствие на основном языке — приветствия нет совсем
            if (change === 'greeting' && !text[main]) value = null;
            else if (!text[main]) return { ok: false, error: 'main_text_required' } as const;
            else value = text;
          }
          if (change === 'locales') {
            const enabled = value as Locale[];
            if (!enabled.includes(main)) {
              return { ok: false, error: 'main_locale_required' } as const;
            }
            value = { enabled: [...new Set(enabled)], default: main };
          }
          if (change === 'social') {
            const links = cleanSocial(value as Record<string, string>);
            if (!links) return { ok: false, error: 'bad_social' } as const;
            value = links;
          }
          const parsed = SETTING_SCHEMAS[key].safeParse(value);
          if (!parsed.success) return { ok: false, error: 'invalid' } as const;
          if (canonical(parsed.data) !== canonical(before.settings[key] ?? null)) {
            next.push({ change, key, value: parsed.data });
          }
        }

        let nav: NavRow[] | null = null;
        if (patch.nav) {
          const known = new Set(before.nav.map((n) => n.key));
          const keys = new Set(patch.nav.map((n) => n.key));
          // список вкладок на странице устарел или прислан не целиком
          if (
            keys.size !== patch.nav.length ||
            keys.size !== known.size ||
            [...keys].some((k) => !known.has(k))
          ) {
            return { ok: false, error: 'tabs_changed' } as const;
          }
          nav = patch.nav.map((n, position) => ({
            key: n.key,
            label: cleanText(n.label),
            visible: n.visible,
            position,
          }));
          if (nav.some((n) => !n.label[main])) {
            return { ok: false, error: 'tab_label_required' } as const;
          }
          if (nav.some((n) => Object.values(n.label).some((v) => v.length > LABEL_MAX))) {
            return { ok: false, error: 'invalid' } as const;
          }
          const [start] = await tx
            .select({ key: navItems.key })
            .from(navItems)
            .where(eq(navItems.isDefault, true));
          const visible = nav.filter((n) => n.visible);
          // те же правила держат CHECK и триггер БД
          if (
            // вкладки, которых ещё нет, слушатель не увидит
            visible.filter((n) => isReadyTab(n.key)).length < 2 ||
            visible.length > 5 ||
            !visible.some((n) => n.key === start?.key)
          ) {
            return { ok: false, error: 'tabs_count' } as const;
          }
          const was = before.nav.map((n, position) => ({ ...n, position }));
          if (canonical(nav) === canonical(was)) nav = null;
        }

        const changed: SiteChange[] = [
          ...next.map((n) => n.change),
          ...(nav ? ['nav' as const] : []),
        ];
        if (changed.length === 0) {
          // «оставить как есть» — тоже выбор: шаг на экране «Сегодня» должен закрыться
          const done = await configuredIn(tx);
          if (input.name && !done.name) changed.push('name');
          if (input.palette && !done.palette) changed.push('palette');
        }
        if (changed.length === 0) return { ok: true, changed } as const;
        await ensureBaseline(tx, actorId, before);
        for (const n of next) await writeSetting(tx, n.key, n.value);
        if (nav) await writeNav(tx, nav);
        const after = await readSnapshot(tx);
        const version = await record(tx, actorId, { ...after, changed });
        await audit(tx, {
          actorId,
          action: 'site.edit',
          entity: 'site',
          entityId: version,
          before,
          after: { ...after, changed },
        });
        return { ok: true, changed } as const;
      });
    },

    /**
     * Последние снимки, сначала новые; первый — то, что на сайте сейчас.
     * Исходное состояние есть в списке всегда, сколько бы раз ни сохраняли.
     */
    async versions(): Promise<Array<{ id: string; at: Date; changed: SiteChange[] }>> {
      const query = () =>
        db
          .select({
            id: configVersions.id,
            at: configVersions.createdAt,
            data: configVersions.data,
          })
          .from(configVersions)
          .where(eq(configVersions.entity, ENTITY))
          .$dynamic();
      const rows = await query()
        .orderBy(desc(configVersions.createdAt), desc(configVersions.id))
        .limit(VERSIONS_SHOWN);
      const [first] = await query().orderBy(asc(configVersions.createdAt)).limit(1);
      if (first && !rows.some((r) => r.id === first.id)) rows.push(first);
      return rows.map((r) => ({ id: r.id, at: r.at, changed: (r.data as Snapshot).changed }));
    },

    /** Вернуть сайт к снимку. Возврат — тоже правка: его самого можно отменить. */
    async restore(
      actorId: string,
      id: string,
    ): Promise<{ ok: true } | { ok: false; error: 'not_found' }> {
      return db.transaction(async (tx) => {
        await lock(tx);
        const [row] = await tx
          .select({ data: configVersions.data })
          .from(configVersions)
          .where(and(eq(configVersions.id, id), eq(configVersions.entity, ENTITY)));
        if (!row) return { ok: false, error: 'not_found' } as const;
        const target = row.data as Snapshot;
        const before = await readSnapshot(tx);
        const changed: SiteChange[] = [];
        for (const change of Object.keys(PATCH_KEY) as Array<keyof typeof PATCH_KEY>) {
          const key = PATCH_KEY[change];
          const value = target.settings[key] ?? null;
          if (canonical(value) === canonical(before.settings[key] ?? null)) continue;
          changed.push(change);
          await writeSetting(tx, key, value);
        }
        if (canonical(target.nav) !== canonical(before.nav)) {
          changed.push('nav');
          await writeNav(tx, target.nav);
        }
        if (changed.length === 0) return { ok: true } as const;
        const after = await readSnapshot(tx);
        const version = await record(tx, actorId, { ...after, changed });
        await audit(tx, {
          actorId,
          action: 'site.restore',
          entity: 'site',
          entityId: version,
          before,
          after: { ...after, changed, from: id },
        });
        return { ok: true } as const;
      });
    },

    configured: () => configuredIn(db),
  };
}

export type SiteEditor = ReturnType<typeof createSiteEditor>;
