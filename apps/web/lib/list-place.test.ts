import { describe, expect, it } from 'vitest';
import { listPlace, type PlaceMark } from './list-place';

const lessons = ['a', 'b', 'c', 'd'].map((slug, i) => ({ slug, number: i + 1 }));
const place = (marks: Record<string, Partial<PlaceMark>>) => {
  const p = listPlace(lessons, (slug) =>
    marks[slug] ? { completed: false, positionSec: 0, at: 0, ...marks[slug] } : null,
  );
  return [p.done, p.target?.number ?? null, p.target?.started ?? null];
};

describe('где остановился в плейлисте', () => {
  it('ещё не начинал — первый урок', () => expect(place({})).toEqual([0, 1, false]));
  it('случайное открытие на пару секунд местом не считается', () =>
    expect(place({ c: { positionSec: 4, at: 5 } })).toEqual([0, 1, false]));
  it('недослушанный урок — он сам', () =>
    expect(place({ a: { completed: true, at: 1 }, b: { positionSec: 60, at: 2 } })).toEqual([
      1,
      2,
      true,
    ]));
  it('дослушал — следующий, уже дослушанные пропускаются', () =>
    expect(place({ b: { completed: true, at: 1 }, a: { completed: true, at: 2 } })).toEqual([
      2,
      3,
      false,
    ]));
  it('послушал последний вне очереди — прежнее место не теряется', () => {
    expect(place({ a: { completed: true, at: 1 }, d: { completed: true, at: 2 } })).toEqual([
      2,
      2,
      false,
    ]);
    expect(place({ d: { completed: true, at: 2 } })).toEqual([1, 1, false]);
  });
  it('просмотрено всё — вести некуда', () => {
    const c = { completed: true, at: 1 };
    expect(place({ a: c, b: c, c, d: c })).toEqual([4, null, null]);
  });
});
