import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { buildMessages, formatLocale, publicMessages } from './messages';
import ar from '../messages/ar.json';
import ru from '../messages/ru.json';

describe('buildMessages', () => {
  it('русский — полный набор', () => {
    expect(buildMessages('ru').auth.loginTitle).toBe('Вход');
  });
  it('арабский берёт перевод, а недостающее — из русского', () => {
    const ar = buildMessages('ar');
    expect(ar.auth.loginTitle).toBe('تسجيل الدخول');
    expect(ar.studio.materialsTitle).toBe(ru.studio.materialsTitle);
  });
  it('правки из конструктора накладываются только на существующие ключи нужного языка', () => {
    const m = buildMessages('ce', [
      { key: 'home.title', value: { ce: 'Коьрта агIо' } },
      { key: 'no.such.key', value: { ce: 'x' } },
      { key: 'auth.loginTitle', value: { ru: 'Только по-русски' } },
    ]);
    expect(m.home.title).toBe('Коьрта агIо');
    expect(m.auth.loginTitle).toBe('Вход');
    expect((m as unknown as Record<string, unknown>).no).toBeUndefined();
  });
  it('ключи во всех языках подмножество русских', () => {
    const keys = (t: object, p = ''): string[] =>
      Object.entries(t).flatMap(([k, v]) =>
        typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`],
      );
    const ruKeys = new Set(keys(ru));
    for (const locale of ['ce', 'ar'] as const) {
      for (const key of keys(buildMessages(locale))) expect(ruKeys.has(key)).toBe(true);
    }
  });

  it('арабский: переведены все тексты слушателя, с теми же подстановками и без кириллицы', () => {
    type Tree = { [key: string]: string | Tree };
    const flat = (t: Tree, p = ''): Array<[string, string]> =>
      Object.entries(t).flatMap(([k, v]) =>
        typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v] as [string, string]],
      );
    /** {count, plural, …} → «{count», <link> → «<link>»: порядок и повторы не важны. */
    const slots = (text: string) =>
      [...new Set(text.match(/\{\s*[a-zA-Z]\w*(?=\s*[,}])|<\/?\w+>/g) ?? [])].sort();
    const listener = Object.fromEntries(
      Object.entries(ru).filter(([part]) => part !== 'studio' && part !== 'cabinet'),
    );
    const translated = new Map(flat(ar as Tree));
    for (const [key, text] of flat(listener as Tree)) {
      const value = translated.get(key);
      expect(value, `нет перевода: ${key}`).toBeTruthy();
      expect(value, key).not.toMatch(/[а-яё]/i);
      expect(slots(value!), key).toEqual(slots(text));
    }
  });

  it('правка из конструктора не меняет общие тексты других запросов и языков', () => {
    buildMessages('ar', [{ key: 'me.roles.admin', value: { ar: 'AR-OVERRIDE' } }]);
    buildMessages('ru', [{ key: 'auth.loginTitle', value: { ru: 'Временный' } }]);
    const fresh = buildMessages('ru');
    expect(fresh.me.roles.admin).toBe('Администратор');
    expect(fresh.auth.loginTitle).toBe('Вход');
  });

  it('числа с русским текстом в чеченском интерфейсе — по русским правилам', () => {
    const t = createTranslator({ locale: formatLocale('ce'), messages: buildMessages('ce') });
    expect(t('lectures.lessonsCount', { count: 5 })).toBe('5 уроков');
    expect(t('lectures.lessonsCount', { count: 599 })).toBe('599 уроков');
    expect(t('lectures.lessonsCount', { count: 21 })).toBe('21 урок');
  });

  it('повторы в списке ссылок не считаются «уже на сайте»', () => {
    const t = createTranslator({ locale: 'ru', messages: buildMessages('ru') });
    const counts = { ready: 1, exists: 0, errors: 0 };
    expect(t('studio.links.summary', { ...counts, repeats: 0 })).toBe(
      'Можно добавить: 1. Уже на сайте: 0. Ошибок: 0.',
    );
    expect(t('studio.links.summary', { ...counts, repeats: 2 })).toBe(
      'Можно добавить: 1. Уже на сайте: 0. Повторов в списке: 2. Ошибок: 0.',
    );
  });

  it('название урока внутри арабской строки изолировано: «01 -» остаётся в начале', () => {
    const t = createTranslator({ locale: formatLocale('ar'), messages: buildMessages('ar') });
    const title = '01 - Ансараш';
    expect(t('places.lesson', { title })).toContain(`«\u2068${title}\u2069»`);
    expect(t('places.playlist', { title })).toContain(`«\u2068${title}\u2069»`);
  });

  it('«Вход нужен…» называет только включённые разделы', () => {
    const all = { questions: 'on', quizzes: 'on', polls: 'on' };
    const none = { questions: 'off', quizzes: 'off', polls: 'off' };
    const ru = createTranslator({ locale: 'ru', messages: buildMessages('ru') });
    expect(ru('auth.why', all)).toBe(
      'Вход нужен, чтобы задавать вопросы, проходить тесты, голосовать в опросах, продолжать уроки на любом устройстве и сохранять моменты.',
    );
    expect(ru('auth.why', { ...none, quizzes: 'on' })).toBe(
      'Вход нужен, чтобы проходить тесты, продолжать уроки на любом устройстве и сохранять моменты.',
    );
    expect(ru('auth.why', none)).toBe(
      'Вход нужен, чтобы продолжать уроки на любом устройстве и сохранять моменты.',
    );
    const ar = createTranslator({ locale: 'ar', messages: buildMessages('ar') });
    expect(ar('auth.why', all)).toBe(
      'تسجيل الدخول مطلوب لطرح الأسئلة ولحل الاختبارات وللتصويت في الاستطلاعات ولمتابعة الدروس على أي جهاز وحفظ اللحظات.',
    );
    expect(ar('auth.why', { ...none, polls: 'on' })).toBe(
      'تسجيل الدخول مطلوب للتصويت في الاستطلاعات ولمتابعة الدروس على أي جهاز وحفظ اللحظات.',
    );
    expect(ar('auth.why', none)).toBe(
      'تسجيل الدخول مطلوب لمتابعة الدروس على أي جهاز وحفظ اللحظات.',
    );
  });

  it('слушателю не уходят тексты кабинета, а своих хватает', () => {
    const all = buildMessages('ru');
    const sent = publicMessages(all);
    expect(Object.keys(sent)).not.toContain('studio');
    expect(Object.keys(sent)).not.toContain('cabinet');
    // клиентские компоненты вне кабинета берут тексты только из отправленных разделов
    const root = join(import.meta.dirname, '..');
    const files = ['components', 'app'].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.tsx') && !/(^|\/)(studio|cabinet)\//.test(f))
        .map((f) => join(root, dir, f)),
    );
    for (const file of files) {
      for (const [, key] of readFileSync(file, 'utf8').matchAll(/useTranslations\('([a-z]+)/g)) {
        expect(sent, `${file}: ${key}`).toHaveProperty(key!);
      }
    }
  });
});
