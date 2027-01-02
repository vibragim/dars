import { expect, it } from 'vitest';
import { mergeOrder } from './merge-order';

const list = (ids: string, title = '') => [...ids].map((id) => ({ id, title }));

it('добавленный урок не сбрасывает несохранённый порядок', () => {
  const merged = mergeOrder(list('cab'), list('abcd', 'новое'));
  expect(merged.map((i) => i.id).join('')).toBe('cabd');
  expect(merged.every((i) => i.title === 'новое')).toBe(true);
});
it('исчезнувший на сервере урок уходит', () => {
  expect(mergeOrder(list('cab'), list('ac')).map((i) => i.id)).toEqual(['c', 'a']);
});
