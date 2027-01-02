import { describe, expect, it } from 'vitest';
import { BASE_LOCALE, directionOf, isLocale, LOCALES, pickText } from './locales';

describe('locales', () => {
  it('содержит ровно ru, ce, ar; полный набор текстов — русский', () => {
    expect(LOCALES).toEqual(['ru', 'ce', 'ar']);
    expect(BASE_LOCALE).toBe('ru');
  });

  it('распознаёт только поддерживаемые языки', () => {
    expect(isLocale('ce')).toBe(true);
    expect(isLocale('en')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
  });

  it('арабский — справа налево, остальные — слева направо', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('ru')).toBe('ltr');
    expect(directionOf('ce')).toBe('ltr');
  });

  it('текст: нужный язык, затем основной язык сайта, затем любой заполненный', () => {
    expect(pickText({ ru: 'Да', ar: 'نعم' }, 'ar')).toBe('نعم');
    expect(pickText({ ru: 'Да', ar: 'نعم' }, 'ce', 'ar')).toBe('نعم');
    expect(pickText({ ce: 'ХӀаъ' }, 'ar', 'ru')).toBe('ХӀаъ');
    expect(pickText(null, 'ru')).toBe('');
  });
});
