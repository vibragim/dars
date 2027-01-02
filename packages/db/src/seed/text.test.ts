import { describe, expect, it } from 'vitest';
import { approxDateFromAge, parseDuration, slugify } from './text';

describe('slugify', () => {
  it('транслитерирует кириллицу и убирает палочку', () => {
    expect(slugify('ХIадж некъ')).toBe('khadzh-nek');
    expect(slugify('ПАЙХАМАР ﷺ ХЬЕХАР (ДЕШАР)')).toBe('paykhamar-khekhar-deshar');
  });
  it('не возвращает пустую строку', () => {
    expect(slugify('ﷺ')).toBe('item');
  });
  it('ограничивает длину без дефиса в конце', () => {
    const slug = slugify('очень '.repeat(30), 20);
    expect(slug.length).toBeLessThanOrEqual(20);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('parseDuration', () => {
  it.each([
    ['16:59', 1019],
    ['1:02:03', 3723],
    ['0:05', 5],
  ])('%s → %i', (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });
  it.each([undefined, '', 'abc', '5', '1:2:3:4'])('%s → null', (input) => {
    expect(parseDuration(input)).toBeNull();
  });
});

describe('approxDateFromAge', () => {
  const base = new Date('2026-12-20T00:00:00Z');
  it('вычитает месяцы, недели, годы', () => {
    expect(approxDateFromAge('1 мес. назад', base).toISOString()).toBe('2026-11-20T00:00:00.000Z');
    expect(approxDateFromAge('2 недели назад', base).toISOString()).toBe(
      '2026-12-06T00:00:00.000Z',
    );
    expect(approxDateFromAge('1 год назад', base).getUTCFullYear()).toBe(2025);
  });
  it('без возраста возвращает дату сбора', () => {
    expect(approxDateFromAge(undefined, base)).toBe(base);
  });
});
