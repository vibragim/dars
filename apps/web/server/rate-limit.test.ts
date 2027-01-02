import { describe, expect, it } from 'vitest';
import { createLimiter } from './rate-limit';

describe('ограничение частоты', () => {
  it('пускает max раз за окно, потом говорит, через сколько секунд можно', () => {
    let t = 0;
    const limit = createLimiter(2, 10_000, () => t);
    expect(limit.take('a')).toBe(true);
    t = 4_000;
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(6);
    expect(limit.take('b')).toBe(true);
    t = 10_000; // первая попытка вышла из окна
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(4);
  });

  it('возвращённая попытка не в счёт', () => {
    const limit = createLimiter(1, 1_000, () => 0);
    expect(limit.take('a')).toBe(true);
    limit.refund('a');
    limit.refund('нет такого');
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(1);
  });

  it('старые ключи вычищаются: память не растёт', () => {
    let t = 0;
    const limit = createLimiter(1, 1_000, () => t);
    for (let i = 0; i < 10_000; i++) limit.take(`k${i}`);
    expect(limit.size()).toBe(10_000);
    t = 5_000;
    limit.take('fresh');
    expect(limit.size()).toBe(1);
    expect(limit.take('k0')).toBe(true);
  });
});
