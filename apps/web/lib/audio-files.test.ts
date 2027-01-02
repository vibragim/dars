import { describe, expect, it } from 'vitest';
import { byFileName, titleFromFile, uploadErrorKey } from './audio-files';

describe('название из имени файла', () => {
  it.each([
    ['01_Основы_веры.mp3', '01 Основы веры'],
    ['Урок 12. Сира.M4A', 'Урок 12. Сира'],
    ['Лекция v2.0 (часть 1).wav', 'Лекция v2.0 (часть 1)'],
    ['Таухи\u0438\u0306.mp3', 'Таухи\u0439'],
    ['1-ра дакъа.ogg', '1-ра дакъа'],
  ])('%s → %s', (name, title) => expect(titleFromFile(name)).toBe(title));

  it('имена диктофона и мессенджеров не подставляются', () => {
    for (const n of [
      'AUD-20261223-WA0001.opus',
      'PTT-20261223-WA0010.ogg',
      '20261223 101500.m4a',
    ]) {
      expect(titleFromFile(n)).toBe('');
    }
  });

  it('порядок пачки — по числам, а не по знакам', () => {
    const names = ['Урок 10.mp3', 'Урок 2.mp3', 'Урок 1.mp3'].map((name) => ({ name }));
    expect(byFileName(names).map((f) => f.name)).toEqual([
      'Урок 1.mp3',
      'Урок 2.mp3',
      'Урок 10.mp3',
    ]);
  });

  it('неизвестная ошибка — общий текст', () => {
    expect(uploadErrorKey('empty')).toBe('empty');
    expect(uploadErrorKey('constructor')).toBe('generic');
  });
});
