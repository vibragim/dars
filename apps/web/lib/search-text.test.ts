import { describe, expect, it } from 'vitest';
import { matchesSearch, searchText } from './search-text';

describe('поиск в списке', () => {
  it('регистр, ё и палочка не важны', () => {
    expect(matchesSearch('02.-МостагӀаллийн урок', 'мостагIаллийн')).toBe(true);
    expect(matchesSearch('02.-МостагIаллийн урок', 'мостаг1аллийн')).toBe(true);
    expect(matchesSearch('Всё о посте', 'ВСЕ')).toBe(true);
  });

  it('цифра сама по себе остаётся цифрой', () => {
    expect(searchText('Урок 11')).toBe('урок 11');
    expect(matchesSearch('Урок 12', '12')).toBe(true);
  });

  it('нужны все слова, порядок любой; пустой запрос подходит всему', () => {
    expect(matchesSearch('Битва при Бадре', 'бадре битва')).toBe(true);
    expect(matchesSearch('Битва при Бадре', 'битва ухуд')).toBe(false);
    expect(matchesSearch('Битва при Бадре', '  ')).toBe(true);
  });
});
