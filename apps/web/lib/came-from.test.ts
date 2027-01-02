import { describe, expect, it } from 'vitest';
import { cameFrom } from './came-from';

const history = (index: number, ...paths: string[]) => ({
  currentEntry: { index },
  entries: () => paths.map((p) => ({ url: `https://site.test${p}` })),
});

describe('«назад» возвращает на то же место', () => {
  it('пришли со второй страницы списка', () =>
    expect(cameFrom('/lectures/videos', history(1, '/lectures/videos?page=2', '/l/a'))).toBe(true));
  it('адрес с буквами не латиницей', () =>
    expect(
      cameFrom('/p/къуран', history(1, '/p/%D0%BA%D1%8A%D1%83%D1%80%D0%B0%D0%BD', '/l/a')),
    ).toBe(true));
  it('пришли с другой страницы', () =>
    expect(cameFrom('/lectures/videos', history(1, '/search?q=a', '/l/a'))).toBe(false));
  it('открыли сразу по ссылке', () =>
    expect(cameFrom('/lectures', history(0, '/l/a'))).toBe(false));
  it('браузер не показывает историю', () => expect(cameFrom('/lectures', undefined)).toBe(false));
});
