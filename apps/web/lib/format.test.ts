import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  formatSize,
  longDate,
  parsePage,
  parseStartTime,
  safeDecode,
} from './format';

describe('formatDuration', () => {
  it.each([
    [0, '0:00'],
    [59, '0:59'],
    [754, '12:34'],
    [3723, '1:02:03'],
    [36000, '10:00:00'],
  ])('%i → %s', (sec, text) => expect(formatDuration(sec)).toBe(text));

  it('пустое и неверное — null', () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(-1)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
  });
});

describe('parseStartTime', () => {
  it.each([
    ['754', 754],
    ['12m34s', 754],
    ['1h2m3s', 3723],
    ['90s', 90],
    [undefined, 0],
    ['', 0],
    ['-5', 0],
    ['abc', 0],
    ['999999', 0], // больше суток
    ['1e3', 0],
  ])('%s → %i', (raw, sec) => expect(parseStartTime(raw)).toBe(sec));
  it('берёт первое значение массива', () => expect(parseStartTime(['10', '20'])).toBe(10));
});

describe('parsePage', () => {
  it.each([
    ['2', 2],
    [undefined, 1],
    ['0', 1],
    ['-1', 1],
    ['x', 1],
    ['99999', 1],
  ])('%s → %i', (raw, n) => expect(parsePage(raw)).toBe(n));
});

describe('safeDecode', () => {
  it('декодирует и не падает на неверной последовательности', () => {
    expect(safeDecode('urok-1')).toBe('urok-1');
    expect(safeDecode('%D1%83')).toBe('у');
    expect(safeDecode('%E0%A4%A')).toBeNull();
    expect(safeDecode('urok%00')).toBeNull();
  });
});

describe('formatSize', () => {
  // пробел между числом и единицей у Intl — неразрывный
  const plain = (text: string) => text.replace(/\s/g, ' ');
  it.each([
    [2.4 * 1024 ** 2, 'ru', '2,4 МБ'],
    [830 * 1024, 'ru', '830 кБ'],
    [12.6 * 1024 ** 2, 'ru', '13 МБ'],
    [100, 'ru', '1 кБ'], // меньше килобайта — не «0 кБ»
    // у чеченского в Intl своих единиц нет (было бы «2.4 MB»): как в русском
    [2.4 * 1024 ** 2, 'ce', '2,4 МБ'],
  ])('%d байт, %s → %s', (bytes, locale, text) => {
    expect(plain(formatSize(bytes, locale))).toBe(text);
  });
});

describe('longDate', () => {
  it('по-русски — без « г.»: в конце предложения не будет двух точек', () => {
    const at = new Date('2026-12-31T22:00:00Z');
    expect(longDate(at, 'Europe/Moscow', 'ru')).toBe('1 января 2027');
    expect(longDate(at, 'UTC', 'ru')).toBe('31 декабря 2026');
    expect(longDate(at, 'UTC', 'ar')).toContain('ديسمبر');
  });
});
