import { describe, expect, it } from 'vitest';
import {
  addDays,
  dateIn,
  dayEnd,
  dayStart,
  isCalendarDate,
  isClockTime,
  timeIn,
  zonedTime,
  zoneName,
} from './zone-time';

describe('время в поясе сайта', () => {
  it('конец дня — полночь следующего дня по времени пояса', () => {
    expect(dayEnd('Europe/Moscow', '2026-12-31').toISOString()).toBe('2026-12-31T21:00:00.000Z');
    expect(dayEnd('UTC', '2026-02-28').toISOString()).toBe('2026-03-01T00:00:00.000Z');
    // в Берлине ночь на 29 марта 2026 — переход на летнее время
    expect(dayEnd('Europe/Berlin', '2026-03-28').toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect(dayEnd('Europe/Berlin', '2026-03-29').toISOString()).toBe('2026-03-29T22:00:00.000Z');
  });

  it('часы переводят ровно в полночь: день начинается с перевода', () => {
    // Чили: 6 сентября 2026 в 00:00 часы переходят на 01:00 — полуночи нет
    expect(dayEnd('America/Santiago', '2026-09-05').toISOString()).toBe('2026-09-06T04:00:00.000Z');
    // Египет: 24 апреля 2026 в 00:00 — на 01:00
    expect(dayEnd('Africa/Cairo', '2026-04-23').toISOString()).toBe('2026-04-23T22:00:00.000Z');
    // Куба: 8 марта 2026 в 00:00 — на 01:00
    expect(dayEnd('America/Havana', '2026-03-07').toISOString()).toBe('2026-03-08T05:00:00.000Z');
    // Ливан: 25 октября 2026 в 00:00 часы уходят назад, на 23:00 — день длиннее
    expect(dayEnd('Asia/Beirut', '2026-10-24').toISOString()).toBe('2026-10-24T22:00:00.000Z');
  });

  it('начало дня и счёт дней по календарю', () => {
    expect(dayStart('Europe/Moscow', '2027-01-01').toISOString()).toBe('2026-12-31T21:00:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-24', 30)).toBe('2027-01-23');
  });

  it('дата по времени пояса, а не по UTC', () => {
    const late = new Date('2026-12-31T22:30:00Z');
    expect(dateIn('Europe/Moscow', late)).toBe('2027-01-01');
    expect(dateIn('UTC', late)).toBe('2026-12-31');
  });

  it('только настоящие даты календаря', () => {
    expect(isCalendarDate('2026-12-31')).toBe(true);
    expect(isCalendarDate('2028-02-29')).toBe(true);
    for (const bad of ['2026-02-30', '2026-13-01', '26-12-31', '2026-12-31T00:00', ''])
      expect(isCalendarDate(bad)).toBe(false);
  });

  it('пояс называется словами на языке экрана, а не «по времени сайта»', () => {
    const at = new Date('2026-12-31T12:00:00Z');
    expect(zoneName('Europe/Moscow', 'ru', at)).toBe('Москва, стандартное время');
    expect(zoneName('Europe/Moscow', 'ar', at)).toBe('توقيت موسكو الرسمي');
    // летом и зимой названия у некоторых поясов разные: берётся то, что сейчас
    expect(zoneName('Europe/Berlin', 'ru', at)).toBe('Центральная Европа, стандартное время');
    expect(zoneName('Europe/Berlin', 'ru', new Date('2026-07-01T12:00:00Z'))).toBe(
      'Центральная Европа, летнее время',
    );
  });
  it('время суток по поясу: туда и обратно, перевод часов', () => {
    const at = zonedTime('Europe/Moscow', '2026-12-25', '19:30');
    expect(at.toISOString()).toBe('2026-12-25T16:30:00.000Z');
    expect(timeIn('Europe/Moscow', at)).toBe('19:30');
    expect(dateIn('Europe/Moscow', at)).toBe('2026-12-25');
    // Берлин: зимой UTC+1, летом UTC+2
    expect(zonedTime('Europe/Berlin', '2026-01-10', '09:00').toISOString()).toBe(
      '2026-01-10T08:00:00.000Z',
    );
    expect(zonedTime('Europe/Berlin', '2026-07-10', '09:00').toISOString()).toBe(
      '2026-07-10T07:00:00.000Z',
    );
    // 02:30 в ночь перевода вперёд не существует — сдвиг на час позже
    expect(timeIn('Europe/Berlin', zonedTime('Europe/Berlin', '2026-03-29', '02:30'))).toBe(
      '03:30',
    );
    expect(timeIn('Europe/Moscow', new Date('2026-12-25T21:05:00Z'))).toBe('00:05');
  });

  it('только настоящее время суток', () => {
    for (const ok of ['00:00', '09:05', '23:59']) expect(isClockTime(ok)).toBe(true);
    for (const bad of ['24:00', '9:05', '12:60', '12:5', 'ab:cd', ''])
      expect(isClockTime(bad)).toBe(false);
  });
});
