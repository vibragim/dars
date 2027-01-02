import { describe, expect, it } from 'vitest';
import { lastDay, share, toPollJson } from './poll-view';

describe('вид опроса для браузера', () => {
  it('даты — строками, лишних полей нет', () => {
    const at = new Date('2026-12-31T21:00:00Z');
    const json = toPollJson({
      id: 'p',
      question: 'Вопрос?',
      multiple: false,
      open: true,
      closesAt: at,
      voters: 3,
      results: false,
      options: [{ id: 'o', text: 'Да', votes: null }],
      mine: null,
      place: { kind: 'lesson', id: 'l', slug: 's', title: { ru: 'Урок' } },
      publishedAt: at,
    } as Parameters<typeof toPollJson>[0]);
    expect(json).toEqual({
      id: 'p',
      question: 'Вопрос?',
      multiple: false,
      open: true,
      closesAt: '2026-12-31T21:00:00.000Z',
      voters: 3,
      results: false,
      options: [{ id: 'o', text: 'Да', votes: null }],
      mine: null,
    });
  });

  it('доля — целые проценты от голосовавших', () => {
    expect(share(1, 3)).toBe(33);
    expect(share(2, 3)).toBe(67);
    expect(share(0, 0)).toBe(0);
    // 29 из 200 — ровно 14,5%: без ошибки дробей округляется вверх
    expect(share(29, 200)).toBe(15);
    expect(share(1, 8)).toBe(13);
  });

  it('последний день — накануне срока, по поясу сайта', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    // срок — полночь 1 января по Москве
    expect(lastDay('2026-12-31T21:00:00Z', 'Europe/Moscow', 'ru', now)).toBe('31 декабря');
    expect(lastDay('2026-12-31T21:00:00Z', 'UTC', 'ru', now)).toBe('31 декабря');
  });

  it('не в этом году — с годом: «до 1 января» иначе читается как прошедшее', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    expect(lastDay('2027-01-01T21:00:00Z', 'Europe/Moscow', 'ru', now)).toMatch(/^1 января 2027/);
    expect(lastDay('2026-12-31T21:00:00Z', 'Europe/Moscow', 'ru', new Date('2027-01-05'))).toMatch(
      /^31 декабря 2026/,
    );
  });
});
