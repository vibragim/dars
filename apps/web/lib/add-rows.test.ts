import { describe, expect, it } from 'vitest';
import { drafts, looksLikeLinks, newRow, untitled } from './add-rows';

const row = (key: string, over = {}) => newRow({ key, kind: 'file', source: key, ...over });

describe('строки окна «Добавить»', () => {
  it('без названия: невидимые знаки не считаются, ошибки и уже добавленные пропускаем', () => {
    const rows = [
      row('a', { title: 'Урок' }),
      row('b', { title: ' \u200b ' }),
      row('c', { state: 'error' }),
      row('d', { state: 'exists' }),
    ];
    expect(untitled(rows).map((r) => r.key)).toEqual(['b']);
  });
  it('черновики — только строки с уроком', () => {
    expect(drafts([row('a'), row('b', { lesson: 'L' })]).map((r) => r.lesson)).toEqual(['L']);
  });
  it('вставленная ссылка узнаётся, обычный текст — нет', () => {
    expect(looksLikeLinks('Смотрите: https://youtu.be/abc')).toBe(true);
    expect(looksLikeLinks('просто текст')).toBe(false);
  });
});
