import { describe, expect, it, vi } from 'vitest';
import { beginNavigation, pathOf, pendingHref, subscribe } from './nav-pending';

describe('переход в пути', () => {
  it('виден с нажатия до открытия страницы', () => {
    const seen = vi.fn();
    const stop = subscribe(seen);
    const done = beginNavigation('/lectures');
    expect(pendingHref()).toBe('/lectures');
    done();
    expect(pendingHref()).toBeNull();
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
  });

  it('нажали другую ссылку, не дождавшись: конец первой не гасит вторую', () => {
    const first = beginNavigation('/lectures');
    const second = beginNavigation('/me');
    first();
    expect(pendingHref()).toBe('/me');
    second();
    expect(pendingHref()).toBeNull();
  });

  it.each([
    ['/lectures/videos?page=2', '/lectures/videos'],
    ['/#main', '/'],
    ['?page=2', '/'],
    ['/me', '/me'],
  ])('путь из %s — %s', (href, path) => expect(pathOf(href)).toBe(path));
});
