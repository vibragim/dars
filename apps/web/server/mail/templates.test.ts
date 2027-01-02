import { describe, expect, it } from 'vitest';
import { NEUTRAL_SETTINGS } from '@it/db';
import { mailBrand, mailLocale, renderMail, renderNotice, type NoticeMail } from './templates';

/** Письма-уведомления (ADR 0020): тема, текст и где выключить. */

const BRAND = { locale: 'ru' as const, name: 'Школа лектора', greeting: null };
const SETTINGS = 'https://lectures.example/me/notifications';
const render = (n: NoticeMail) => renderNotice(n, BRAND, SETTINGS);

describe('письма-уведомления', () => {
  it('в каждом — подпись и заголовок, где выключить', () => {
    const mail = render({
      kind: 'announcement',
      title: 'Расписание на январь',
      body: 'Уроки по средам.',
      link: null,
      page: 'https://lectures.example/news/1',
    });
    expect(mail.subject).toBe('Расписание на январь');
    expect(mail.listUnsubscribe).toBe(SETTINGS);
    expect(mail.text).toMatch(/^Здравствуйте!\n\nРасписание на январь\n\nУроки по средам\./);
    expect(mail.text).not.toContain('Ссылка:');
    expect(mail.text).toContain(
      `— «Школа лектора»\nПисьмо пришло, потому что вы включили письма о новостях и эфирах. Настроить или выключить: ${SETTINGS}`,
    );
  });

  it('эфир: «Эфир:» в теме не повторяется; ссылки нет — так и сказано', () => {
    const live = (title: string, link: string | null, now = false): NoticeMail => ({
      kind: 'live',
      title,
      body: '',
      when: '15 января в 19:30 (Москва)',
      platform: 'Zoom',
      link,
      page: 'https://lectures.example/news/2',
      now,
    });
    expect(render(live('Вопросы и ответы', null)).subject).toBe('Эфир: Вопросы и ответы');
    expect(render(live('Эфир по книге', null)).subject).toBe('Эфир по книге');
    const text = render(live('Вопросы и ответы', 'https://zoom.us/j/1')).text;
    expect(text).toContain(
      'Когда: 15 января в 19:30 (Москва)\nГде: Zoom\nСсылка на эфир: https://zoom.us/j/1',
    );
    expect(render(live('Вопросы и ответы', null, true)).text).toContain('Эфир уже идёт.');
  });

  it('сводка: темы по составу, «и ещё N», тесты отдельным списком', () => {
    const lesson = { title: 'Урок 1', collection: 'Сира', url: 'https://lectures.example/l/u1' };
    const quiz = { title: 'Тест по Сире', url: 'https://lectures.example/tests/q' };
    const digest = (lessons: number, more: number, quizzes: number): NoticeMail => ({
      kind: 'digest',
      lessons: Array.from({ length: lessons }, () => lesson),
      more,
      quizzes: Array.from({ length: quizzes }, () => quiz),
      site: 'https://lectures.example/',
    });
    expect(render(digest(1, 0, 0)).subject).toBe('Новый урок: Урок 1');
    expect(render(digest(2, 0, 0)).subject).toBe('Новые уроки');
    expect(render(digest(0, 0, 1)).subject).toBe('Пора повторить тест');
    expect(render(digest(0, 0, 2)).subject).toBe('Пора повторить тесты');
    const both = render(digest(10, 3, 1));
    expect(both.subject).toBe('Новые уроки и повторение тестов');
    expect(both.text).toContain('И ещё 3 — на сайте: https://lectures.example/');
    expect(both.text).toContain(
      'Пора повторить тест:\n— Тест по Сире\n  https://lectures.example/tests/q',
    );
    expect(both.text).toContain('вы включили письма о новых уроках и повторении тестов');
  });
});

describe('язык писем', () => {
  const locales = (enabled: Array<'ru' | 'ce' | 'ar'>, main: 'ru' | 'ce' | 'ar') => ({
    enabled,
    default: main,
  });

  it('язык человека; выключенный на сайте — основной; чеченских текстов нет — русский', () => {
    expect(mailLocale('ar', locales(['ru', 'ar'], 'ru'))).toBe('ar');
    expect(mailLocale('ar', locales(['ru'], 'ru'))).toBe('ru');
    expect(mailLocale('ru', locales(['ar'], 'ar'))).toBe('ar');
    expect(mailLocale('ce', locales(['ru', 'ce', 'ar'], 'ru'))).toBe('ru');
  });

  const brand = mailBrand(
    {
      ...NEUTRAL_SETTINGS,
      'site.name': { ru: 'Школа лектора', ar: 'مدرسة المحاضر' },
      'site.greeting': null,
      'site.locales': locales(['ru', 'ar'], 'ru'),
    },
    'ar',
  );

  it('арабские письма входа — целиком на арабском, ссылка на месте', () => {
    expect(brand).toEqual({ locale: 'ar', name: 'مدرسة المحاضر', greeting: null });
    const link = 'https://lectures.example/auth/x#token';
    for (const kind of [
      'verify',
      'alreadyRegistered',
      'reset',
      'locked',
      'questionAnswered',
    ] as const) {
      const mail = renderMail(kind, { link, minutes: 15 }, brand);
      expect(mail.text, kind).toContain(`\n${link}`);
      expect(mail.subject + mail.text, kind).not.toMatch(/[а-яё]/i);
    }
    expect(renderMail('locked', { link, minutes: 15 }, brand).text).toContain('15');
  });

  it('арабские уведомления: русские только названия, внутри строки они изолированы', () => {
    const page = 'https://lectures.example/news/1';
    const title = '01 - Урок';
    const notices: NoticeMail[] = [
      { kind: 'announcement', title, body: 'Урок', link: page, page, update: true },
      {
        kind: 'live',
        title,
        body: '',
        when: '15',
        platform: 'Zoom',
        link: null,
        page,
        now: false,
      },
      {
        kind: 'digest',
        lessons: [{ title, collection: 'Урок', url: page }],
        more: 2,
        quizzes: [{ title, url: page }],
        site: page,
      },
      {
        kind: 'digest',
        lessons: [{ title, collection: 'Урок', url: page }],
        more: 0,
        quizzes: [],
        site: page,
      },
    ];
    for (const notice of notices) {
      const mail = renderNotice(notice, brand, SETTINGS);
      expect((mail.subject + mail.text).replaceAll('Урок', '')).not.toMatch(/[а-яё]/i);
      expect(mail.text).toContain(SETTINGS);
    }
    expect(renderNotice(notices[3]!, brand, SETTINGS).subject).toContain(`\u2068${title}\u2069`);
  });
});
