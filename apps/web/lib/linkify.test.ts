import { describe, expect, it } from 'vitest';
import { linkParts } from './linkify';

describe('адреса в тексте записи', () => {
  it('https-адрес — ссылка, знак в конце фразы — не часть адреса', () => {
    expect(linkParts('Запись: https://t.me/kanal/12. Смотрите!')).toEqual([
      { text: 'Запись: ' },
      { text: 'https://t.me/kanal/12', href: 'https://t.me/kanal/12' },
      { text: '. Смотрите!' },
    ]);
    expect(linkParts('(см. https://zoom.us/j/1?pwd=a)')).toEqual([
      { text: '(см. ' },
      { text: 'https://zoom.us/j/1?pwd=a', href: 'https://zoom.us/j/1?pwd=a' },
      { text: ')' },
    ]);
    // скобка, открытая в самом адресе, — его часть
    expect(linkParts('https://ru.wikipedia.org/wiki/X_(y)')).toEqual([
      { text: 'https://ru.wikipedia.org/wiki/X_(y)', href: 'https://ru.wikipedia.org/wiki/X_(y)' },
    ]);
  });

  it('не https, с логином, без домена — остаётся текстом', () => {
    for (const line of [
      'http://t.me/x',
      'javascript:alert(1)',
      'https://user:pw@t.me/x',
      'https://localhost/x',
      't.me/kanal',
      'просто текст',
      '',
    ]) {
      expect(linkParts(line).every((p) => p.href === undefined)).toBe(true);
      expect(
        linkParts(line)
          .map((p) => p.text)
          .join(''),
      ).toBe(line);
    }
  });

  it('несколько адресов в строке; текст собирается обратно без потерь', () => {
    const line = 'Telegram https://t.me/a, YouTube https://youtu.be/b»';
    const parts = linkParts(line);
    expect(parts.filter((p) => p.href).map((p) => p.href)).toEqual([
      'https://t.me/a',
      'https://youtu.be/b',
    ]);
    expect(parts.map((p) => p.text).join('')).toBe(line);
  });
});
