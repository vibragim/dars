import { describe, expect, it } from 'vitest';
import { reviewDue, reviewPlan } from './review';
import { dayStart } from './zone-time';

/** Попытка в день n (с 1 января 2026) в заданный час UTC. */
const at = (n: number, hours = 0) => new Date(Date.UTC(2026, 0, 1 + n, hours));
const date = (n: number) => at(n).toISOString().slice(0, 10);
/** Срок — начало календарного дня по поясу сайта. */
const due = (n: number, zone = 'UTC') => ({ due: dayStart(zone, date(n)), dueOn: date(n) });

describe('повторение 1/7/30', () => {
  it('ещё не проходили — повторять нечего', () => {
    expect(reviewPlan([], 'UTC')).toEqual({ done: 0, due: null, dueOn: null });
  });

  it('после первого прохождения — на следующий день, затем через 7 и через 30 дней', () => {
    expect(reviewPlan([at(0)], 'UTC')).toEqual({ done: 1, ...due(1) });
    expect(reviewPlan([at(0), at(1)], 'UTC')).toEqual({ done: 2, ...due(8) });
    expect(reviewPlan([at(0), at(1), at(9)], 'UTC')).toEqual({ done: 3, ...due(39) });
    expect(reviewPlan([at(0), at(1), at(9), at(40)], 'UTC')).toEqual({
      done: 4,
      due: null,
      dueOn: null,
    });
    expect(reviewPlan([at(0), at(1), at(9), at(40), at(90)], 'UTC').done).toBe(4);
  });

  it('повтор раньше срока не засчитывается и срок не сдвигает', () => {
    expect(reviewPlan([at(0), at(0, 5), at(0, 20)], 'UTC')).toEqual({ done: 1, ...due(1) });
    expect(reviewPlan([at(0), at(1), at(3)], 'UTC')).toEqual({ done: 2, ...due(8) });
  });

  it('срок — календарный день по поясу сайта: повтор в этот день засчитывается с утра', () => {
    // прошли в 21:00 по Москве (18:00 UTC) 24 декабря — повторить можно с начала 25-го
    const first = new Date('2026-12-24T18:00:00Z');
    const plan = reviewPlan([first], 'Europe/Moscow');
    expect(plan.dueOn).toBe('2026-12-25');
    expect(plan.due?.toISOString()).toBe('2026-12-24T21:00:00.000Z');
    const morning = new Date('2026-12-25T06:00:00Z'); // 09:00 по Москве
    expect(reviewPlan([first, morning], 'Europe/Moscow')).toMatchObject({
      done: 2,
      dueOn: '2027-01-01',
    });
    // по UTC это ещё 24-е: тот же повтор засчитан не был бы раньше полуночи UTC
    expect(reviewPlan([first], 'UTC').dueOn).toBe('2026-12-25');
  });

  it('порядок попыток не важен', () => {
    expect(reviewPlan([at(9), at(0), at(1)], 'UTC')).toEqual({ done: 3, ...due(39) });
  });

  it('пора повторить — когда наступил день срока', () => {
    const plan = reviewPlan([at(0, 12)], 'UTC');
    expect(reviewDue(plan, at(0, 23))).toBe(false);
    expect(reviewDue(plan, at(1))).toBe(true);
    expect(reviewDue(reviewPlan([], 'UTC'), at(5))).toBe(false);
  });
});
