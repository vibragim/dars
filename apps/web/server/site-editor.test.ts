import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_NAV, parseSiteSettings, schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createSiteEditor, type SiteEditor } from './site-editor';

let db: Database;
let stop: () => Promise<void>;
let editor: SiteEditor;
let teacher: string;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  editor = createSiteEditor(db);
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = u!.id;
});
afterAll(async () => stop?.());

beforeEach(async () => {
  await db.delete(schema.configVersions);
  await db.delete(schema.siteSettings);
  await db.insert(schema.siteSettings).values([
    { key: 'site.profile', value: 'demo' },
    { key: 'site.name', value: { ru: 'Школа', ar: 'مدرسة' } },
    { key: 'site.palette', value: 'emerald' },
    { key: 'site.locales', value: { enabled: ['ru', 'ar'], default: 'ru' } },
    { key: 'secret.youtube_api_key', value: 'v1.шифртекст' },
  ]);
  await db.transaction(async (tx) => {
    await tx.delete(schema.navItems);
    await tx
      .insert(schema.navItems)
      .values(
        DEFAULT_NAV.map((n, position) => ({ ...n, position, isDefault: n.isDefault ?? false })),
      );
  });
});

const settings = async () => parseSiteSettings(await db.select().from(schema.siteSettings));

describe('сохранение настроек сайта', () => {
  it('две открытые страницы: нетронутое поле не затирает чужую правку', async () => {
    const base = {
      name: { ru: 'Школа', ar: 'مدرسة' },
      description: { ru: 'О школе' },
      greeting: {},
    };
    await editor.save(teacher, { description: base.description });
    await editor.save(teacher, { ...base, name: { ru: 'Имя от А' } }, base);
    const r = await editor.save(teacher, { ...base, description: { ru: 'Описание от Б' } }, base);
    expect(r).toEqual({ ok: true, changed: ['description'] });
    const s = await settings();
    expect(s['site.name']).toEqual({ ru: 'Имя от А' });
    expect(s['site.description']).toEqual({ ru: 'Описание от Б' });
  });

  it('название из невидимых знаков — пустое, одинокая половинка эмодзи не роняет сохранение', async () => {
    for (const ru of ['\u200b', '\u3164', '\u2800']) {
      expect((await editor.save(teacher, { name: { ru } })).ok).toBe(false);
    }
    expect((await editor.save(teacher, { name: { ru: 'Школа \ud83d' } })).ok).toBe(true);
    expect((await settings())['site.name']).toEqual({ ru: 'Школа \ufffd' });
  });

  it('одно и то же поле изменили двое — конфликт, без base сохраняет', async () => {
    const base = { name: { ru: 'Школа', ar: 'مدرسة' } };
    await editor.save(teacher, { name: { ru: 'А' } }, base);
    expect(await editor.save(teacher, { name: { ru: 'Б' } }, base)).toEqual({
      ok: false,
      error: 'changed_elsewhere',
    });
    expect((await settings())['site.name']).toEqual({ ru: 'А' });
    expect((await editor.save(teacher, { name: { ru: 'Б' } })).ok).toBe(true);
  });

  it('«сохранить моё» после конфликта берёт только то, что человек менял', async () => {
    const base = { name: { ru: 'Школа', ar: 'مدرسة' }, social: { telegram: 'https://t.me/a_b_c' } };
    await editor.save(teacher, base);
    await editor.save(teacher, {
      name: { ru: 'Чужое', ar: 'جديد' },
      social: { telegram: 'https://t.me/a_b_c', vk: 'https://vk.com/abc' },
    });
    const mine = { name: { ru: 'Моё', ar: 'مدرسة' }, social: { telegram: 'https://t.me/x_y_z' } };
    expect(await editor.save(teacher, mine, base)).toEqual({
      ok: false,
      error: 'changed_elsewhere',
    });
    expect((await editor.save(teacher, mine, base, true)).ok).toBe(true);
    const s = await settings();
    expect(s['site.name']).toEqual({ ru: 'Моё', ar: 'جديد' });
    expect(s['site.social']).toMatchObject({
      telegram: 'https://t.me/x_y_z',
      vk: 'https://vk.com/abc',
    });
  });

  it('вкладки: «сохранить моё» не откатывает чужое название и порядок', async () => {
    const list = async () =>
      (await editor.tabs()).map(({ key, label, visible }) => ({ key, label, visible }));
    const base = await list();
    const theirs = base.map((n, i) => (i === 1 ? { ...n, label: { ru: 'Их слово' } } : n));
    await editor.save(teacher, { nav: [...theirs].reverse() });
    const mine = base.map((n, i) => (i === 0 ? { ...n, label: { ru: 'Моё слово' } } : n));
    expect((await editor.save(teacher, { nav: mine }, { nav: base }, true)).ok).toBe(true);
    const now = await list();
    expect(now.map((n) => n.key)).toEqual(base.map((n) => n.key).reverse());
    expect(now.find((n) => n.key === base[1]!.key)!.label.ru).toBe('Их слово');
    expect(now.find((n) => n.key === base[0]!.key)!.label.ru).toBe('Моё слово');
    await editor.save(teacher, { nav: base });
  });

  it('вкладки: чужое переименование не откатывается со старой страницы', async () => {
    const nav = (await editor.tabs()).map(({ key, label, visible }) => ({ key, label, visible }));
    const renamed = nav.map((n, i) => (i === 1 ? { ...n, label: { ru: 'Уроки' } } : n));
    expect((await editor.save(teacher, { nav: renamed }, { nav })).ok).toBe(true);
    expect(await editor.save(teacher, { nav }, { nav })).toEqual({ ok: true, changed: [] });
    expect((await editor.tabs())[1]!.label.ru).toBe('Уроки');
    expect(await editor.save(teacher, { nav: [...nav].reverse() }, { nav })).toEqual({
      ok: false,
      error: 'changed_elsewhere',
    });
  });

  it('меняет только присланное, пробелы убирает', async () => {
    const r = await editor.save(teacher, { name: { ru: '  Школа Нур ', ar: '' } });
    expect(r).toEqual({ ok: true, changed: ['name'] });
    const s = await settings();
    expect(s['site.name']).toEqual({ ru: 'Школа Нур' });
    expect(s['site.palette']).toBe('emerald');
  });

  it('без названия на основном языке не сохраняет', async () => {
    expect(await editor.save(teacher, { name: { ar: 'مدرسة' } })).toEqual({
      ok: false,
      error: 'main_text_required',
    });
    expect((await settings())['site.name'].ru).toBe('Школа');
  });

  it('пустое приветствие убирает его', async () => {
    await editor.save(teacher, { greeting: { ru: 'Ассаламу алейкум!' } });
    expect((await settings())['site.greeting']).toEqual({ ru: 'Ассаламу алейкум!' });
    // перевод без основного текста приветствие не удерживает
    await editor.save(teacher, { greeting: { ru: ' ', ar: 'السلام عليكم' } });
    expect((await settings())['site.greeting']).toBeNull();
  });

  it('основной язык выключить нельзя, другой — можно', async () => {
    expect(await editor.save(teacher, { locales: ['ar'] })).toEqual({
      ok: false,
      error: 'main_locale_required',
    });
    expect((await editor.save(teacher, { locales: ['ru'] })).ok).toBe(true);
    expect((await settings())['site.locales']).toEqual({ enabled: ['ru'], default: 'ru' });
  });

  it('чужой адрес логотипа и ссылку без https не принимает', async () => {
    for (const patch of [
      { assets: 'https://evil.example/logo' },
      { assets: '/media/brand/../../x' },
    ]) {
      expect(await editor.save(teacher, patch)).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await editor.save(teacher, { social: { telegram: 'https://evil.example/' } })).toEqual({
      ok: false,
      error: 'bad_social',
    });
    await editor.save(teacher, { social: { youtube: 'http://youtube.com/@x' } });
    expect((await settings())['site.social']).toEqual({ youtube: 'https://youtube.com/@x' });
  });

  it('то же значение — не изменение: ни снимка, ни записи в журнале', async () => {
    // jsonb возвращает ключи в другом порядке — это тоже не изменение
    const same = {
      palette: 'emerald' as const,
      name: { ar: 'مدرسة', ru: 'Школа' },
      locales: ['ru' as const, 'ar' as const],
    };
    expect(await editor.save(teacher, { locales: same.locales })).toEqual({
      ok: true,
      changed: [],
    });
    expect(await editor.versions()).toHaveLength(0);
    // на demo первое «оставить как есть» закрывает шаги, второе уже ничего не пишет
    expect(await editor.save(teacher, same)).toEqual({ ok: true, changed: ['name', 'palette'] });
    expect(await editor.configured()).toEqual({ name: true, palette: true });
    expect(await editor.save(teacher, same)).toEqual({ ok: true, changed: [] });
    expect(await editor.versions()).toHaveLength(2);
  });
});

describe('вкладки', () => {
  const tabs = async () =>
    (await editor.tabs()).map(({ key, label, visible }) => ({ key, label, visible }));

  it('переименовать, переставить и скрыть', async () => {
    const list = await tabs();
    const next = [
      list[0]!,
      list[2]!,
      { ...list[1]!, label: { ru: 'Уроки' } },
      { ...list[3]!, visible: false },
    ];
    expect(await editor.save(teacher, { nav: next })).toEqual({ ok: true, changed: ['nav'] });
    expect(await tabs()).toEqual(next);
  });

  it('меньше двух видимых или без главной — нельзя', async () => {
    const list = await tabs();
    const hide = (...keys: string[]) =>
      list.map((t) => (keys.includes(t.key) ? { ...t, visible: false } : t));
    for (const nav of [hide('news', 'questions', 'lectures'), hide('home')]) {
      expect(await editor.save(teacher, { nav })).toEqual({ ok: false, error: 'tabs_count' });
    }
    // «Новости» готовы (этап 4): с «Главной» это уже две вкладки
    expect(await editor.save(teacher, { nav: hide('lectures', 'questions') })).toMatchObject({
      ok: true,
    });
  });

  it('неполный или чужой список не принимает', async () => {
    const list = await tabs();
    for (const nav of [
      list.slice(1),
      [...list, list[0]!],
      [...list.slice(1), { ...list[0]!, key: 'x' }],
    ]) {
      expect(await editor.save(teacher, { nav })).toEqual({ ok: false, error: 'tabs_changed' });
    }
  });
});

describe('история и возврат', () => {
  it('возвращает к состоянию до первой правки и сам отменяется', async () => {
    const before = await editor.tabs();
    await editor.save(teacher, { palette: 'blue' });
    await editor.save(teacher, {
      name: { ru: 'Другое' },
      greeting: { ru: 'Привет' },
      nav: before.map((t) => (t.key === 'news' ? { ...t, visible: false } : t)),
    });
    const versions = await editor.versions();
    expect(versions.map((v) => v.changed)).toEqual([['name', 'greeting', 'nav'], ['palette'], []]);

    expect(await editor.restore(teacher, versions[2]!.id)).toEqual({ ok: true });
    let s = await settings();
    expect(s['site.palette']).toBe('emerald');
    expect(s['site.name']).toEqual({ ru: 'Школа', ar: 'مدرسة' });
    expect(s['site.greeting']).toBeNull();
    expect(await editor.tabs()).toEqual(before);

    await editor.restore(teacher, versions[0]!.id);
    s = await settings();
    expect(s['site.palette']).toBe('blue');
    expect(s['site.name']).toEqual({ ru: 'Другое' });
  });

  it('исходный вид доступен и после многих сохранений', async () => {
    for (let i = 0; i < 22; i += 1) await editor.save(teacher, { name: { ru: `Имя ${i}` } });
    const last = (await editor.versions()).at(-1)!;
    expect(last.changed).toEqual([]);
    await editor.restore(teacher, last.id);
    expect((await settings())['site.name'].ru).toBe('Школа');
  });

  it('основной язык сайта может быть не русским', async () => {
    await db
      .update(schema.siteSettings)
      .set({ value: { enabled: ['ar'], default: 'ar' } })
      .where(eq(schema.siteSettings.key, 'site.locales'));
    expect(await editor.save(teacher, { name: { ru: 'Школа' } })).toMatchObject({ ok: false });
    expect(await editor.save(teacher, { name: { ar: 'النور' } })).toMatchObject({ ok: true });
  });

  it('ключ сервиса в снимок и журнал не попадает и возвратом не стирается', async () => {
    await editor.save(teacher, { palette: 'gold' });
    const [first] = (await editor.versions()).slice(-1);
    await editor.restore(teacher, first!.id);
    const dump = JSON.stringify([
      await db.select().from(schema.configVersions),
      await db.select().from(schema.auditLog),
    ]);
    expect(dump).not.toContain('шифртекст');
    const rows = await db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, 'secret.youtube_api_key'));
    expect(rows).toHaveLength(1);
  });

  it('неизвестный снимок — not_found', async () => {
    expect(await editor.restore(teacher, crypto.randomUUID())).toEqual({
      ok: false,
      error: 'not_found',
    });
  });
});

describe('что уже настроено', () => {
  it('demo и start — пока лектор не сохранил сам; свой профиль — сразу', async () => {
    expect(await editor.configured()).toEqual({ name: false, palette: false });
    await editor.save(teacher, { palette: 'blue' });
    expect(await editor.configured()).toEqual({ name: false, palette: true });
    const setProfile = (value: string) =>
      db
        .update(schema.siteSettings)
        .set({ value })
        .where(eq(schema.siteSettings.key, 'site.profile'));
    // начальный профиль новой установки лектор ещё не назвал
    await setProfile('start');
    expect(await editor.configured()).toEqual({ name: false, palette: true });
    await setProfile('my-school');
    expect(await editor.configured()).toEqual({ name: true, palette: true });
  });
});
