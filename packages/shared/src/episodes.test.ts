import { describe, expect, it } from 'vitest';
import { episodeNumber, numberTemplate, readingOrder } from './episodes';

describe('episodeNumber', () => {
  it('находит номер серии в типичных названиях', () => {
    expect(episodeNumber('02) ХIадж некъ')).toBe(2);
    expect(episodeNumber('21) ГIиллакх хIун ду?')).toBe(21);
    expect(episodeNumber('Тафсир. Урок 12')).toBe(12);
    expect(episodeNumber('Серия №7 — пост')).toBe(7);
    expect(episodeNumber('Часть 3: намаз')).toBe(3);
    expect(episodeNumber('15-й урок по книге')).toBe(15);
    expect(episodeNumber('3-ий урок')).toBe(3);
    expect(episodeNumber('3-я часть')).toBe(3);
    expect(episodeNumber('5-ра дакъа')).toBe(5);
    expect(episodeNumber('Дарс 4')).toBe(4);
    expect(episodeNumber('Лекция 8. О терпении')).toBe(8);
    expect(episodeNumber('Урок 1445')).toBe(1445); // со словом «урок» — и четыре цифры
    expect(episodeNumber('#12 О посте')).toBe(12);
    expect(episodeNumber('10. Введение')).toBe(10);
    expect(episodeNumber('الدرس ١٢')).toBe(12);
    expect(episodeNumber('الحلقة 3')).toBe(3);
    expect(episodeNumber('О терпении')).toBeNull();
  });

  it('не принимает за номер даты, годы, хештеги и обычные числа', () => {
    expect(episodeNumber('Проповедь 5 января')).toBeNull();
    expect(episodeNumber('10.12.2024 Лекция')).toBeNull();
    expect(episodeNumber('1445-й год хиджры')).toBeNull();
    expect(episodeNumber('#2024')).toBeNull();
    expect(episodeNumber('3 языка Корана')).toBeNull();
    expect(episodeNumber('Урок 12345')).toBeNull();
    expect(episodeNumber('Предурок 5')).toBeNull();
    // палочка, записанная цифрой, — не номер
    expect(episodeNumber('Ках1ф сурат')).toBeNull();
  });

  it('свой образец: число в образце — «любой номер», остальное ищется как текст', () => {
    expect(episodeNumber('Тафсир (21)', '(1)')).toBe(21);
    expect(episodeNumber('Тафсир ( 21 )', '(1)')).toBe(21);
    expect(episodeNumber('Тафсир', '(1)')).toBeNull();
    expect(episodeNumber('Iилма 12-ра дакъа', '1-ра дакъа')).toBe(12);
    expect(episodeNumber('Iилма 12 – ра дакъа', '1-ра дакъа')).toBe(12);
    expect(episodeNumber('сийрат 7', 'Сийрат 1')).toBe(7);
    expect(episodeNumber('Сийрат7', 'Сийрат 1')).toBe(7);
    expect(episodeNumber('Сийратан 7', 'Сийрат 1')).toBeNull();
    // образец заменяет правила по умолчанию
    expect(episodeNumber('Урок 3', 'Сийрат 1')).toBeNull();
    // спецсимволы образца — просто текст
    expect(episodeNumber('a.b 4', 'a.b 1')).toBe(4);
    expect(episodeNumber('axb 4', 'a.b 1')).toBeNull();
  });

  it('в образце пробелы и дефисы взаимозаменяемы, сколько бы их ни было', () => {
    // образец, скопированный из названия, находит само это название
    expect(episodeNumber('Урок 1 - - Тафсир', 'Урок 1 - - Тафсир')).toBe(1);
    expect(episodeNumber('Урок 5 -- Тафсир', 'Урок 1 -- Тафсир')).toBe(5);
    expect(episodeNumber('Урок 5 - Тафсир', 'Урок 1 -- Тафсир')).toBe(5);
    expect(episodeNumber('Урок-5', 'Урок 1')).toBe(5);
    expect(episodeNumber('Урок 5', 'Урок-1')).toBe(5);
    expect(episodeNumber('Урок — 7', 'Урок 1')).toBe(7);
    expect(episodeNumber('Iилма 5 - ра дакъа', '1-ра дакъа')).toBe(5);
    // а буквы — нет
    expect(episodeNumber('Уроки 5', 'Урок 1')).toBeNull();
    expect(episodeNumber('Урок 5 Тафсир', 'Урок 1 - Тафсир')).toBe(5);
    expect(episodeNumber('Урок 5 Тафсиры', 'Урок 1 - Тафсир')).toBeNull();
  });

  it('образец без одного числа, без текста рядом или слишком длинный не принимается', () => {
    expect(numberTemplate('Урок 1')).not.toBeNull();
    expect(numberTemplate('1)')).not.toBeNull();
    for (const bad of [
      '',
      '12',
      'Урок',
      'Урок 1 из 20',
      'Урок 12345',
      `${'а'.repeat(60)} 1`,
      // рядом с числом только пробелы и дефисы — подошло бы любое число
      '- 1',
      '1 —',
    ]) {
      expect(numberTemplate(bad), bad).toBeNull();
    }
  });

  it('длинное название и любой образец считаются быстро', () => {
    const title = `${' '.repeat(40)}${'-'.repeat(30)}${'1'.repeat(30)}`;
    const started = Date.now();
    for (const template of ['а - - - 1 - - - а', '1 1', 'a 1 a', '(1)', '1-ра дакъа']) {
      episodeNumber(title, template);
      episodeNumber(title.repeat(3), template);
    }
    episodeNumber(title);
    // «взрывной» поиск шёл бы секунды и часы; запас — чтобы не падать на занятой машине CI
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('readingOrder', () => {
  const list = (...titles: string[]) => titles.map((title) => ({ title }));

  it('плейлист «новые сверху» переворачивает', () => {
    expect(
      readingOrder(list('05) Б', '04) Б', '03) Б', '2) Б', 'Вступление', '01) Б')).map(
        (v) => v.title,
      ),
    ).toEqual(['01) Б', 'Вступление', '2) Б', '03) Б', '04) Б', '05) Б']);
  });

  it('по возрастанию и без номеров не трогает', () => {
    expect(readingOrder(list('Урок 1', 'Урок 2', 'Урок 10')).map((v) => v.title)).toEqual([
      'Урок 1',
      'Урок 2',
      'Урок 10',
    ]);
    expect(readingOrder(list('О терпении', 'О посте')).map((v) => v.title)).toEqual([
      'О терпении',
      'О посте',
    ]);
    const original = list('2) А', '1) А');
    readingOrder(original);
    expect(original[0]!.title).toBe('2) А'); // исходный список не меняется
  });
});
