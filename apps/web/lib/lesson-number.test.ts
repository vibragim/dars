import { describe, expect, it } from 'vitest';
import { hasOwnNumber } from './lesson-number';

describe('номер в названии урока', () => {
  it.each([
    '01) Начало',
    '1. Вера',
    'Сира, урок 12',
    '3-й урок. Намаз',
    '1-ра дакъа',
    'Таухид (7)',
    '№5',
  ])('есть: %s', (t) => expect(hasOwnNumber(t)).toBe(true));
  it.each(['Пять столпов', 'События 1995 года', '40 хадисов', 'Рамадан 2026'])('нет: %s', (t) =>
    expect(hasOwnNumber(t)).toBe(false),
  );
});
