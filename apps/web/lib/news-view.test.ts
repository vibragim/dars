import { describe, expect, it } from 'vitest';
import { liveWhen, shorten } from './news-view';

describe('время эфира словами', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  it('в этом году — без года, по времени сайта, с поясом', () => {
    expect(liveWhen(new Date('2026-12-26T16:30:00Z'), 'Europe/Moscow', 'ru', now)).toEqual({
      when: '26 декабря в 19:30',
      zone: 'Москва',
    });
  });
  it('в другом году — с годом; пояс сайта, а не сервера', () => {
    const r = liveWhen(new Date('2027-01-02T06:05:00Z'), 'Asia/Yekaterinburg', 'ru', now);
    expect(r.when).toMatch(/^2 января 2027 г\.,? в 11:05$/);
  });
});

describe('начало длинного текста', () => {
  it('короткий — как есть, длинный — по слову и с многоточием', () => {
    expect(shorten('Коротко', 20)).toBe('Коротко');
    expect(shorten('Первое слово второе слово третье', 20)).toBe('Первое слово второе…');
  });
  it('не режет букву из двух половин и сохраняет абзацы', () => {
    const text = `${'😀'.repeat(5)}\n\nдальше много текста`;
    expect(shorten(text, 9)).toBe('😀😀😀😀😀…');
    expect(shorten('Абзац один\n\nабзац два длинный', 14)).toBe('Абзац один…');
  });
});
