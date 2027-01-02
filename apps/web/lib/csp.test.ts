import { describe, expect, it } from 'vitest';
import { buildCsp, createNonce } from './csp';

describe('CSP', () => {
  const prod = buildCsp('abc', { dev: false });

  it('разрешает скрипты только с nonce и не разрешает eval в проде', () => {
    expect(prod).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(prod).not.toContain('unsafe-eval');
    expect(prod).not.toContain('unsafe-inline');
  });

  it('запрещает встраивание сайта и плагины', () => {
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("base-uri 'self'");
    expect(prod).toContain('upgrade-insecure-requests');
  });

  it('не подключает внешние CDN, кроме виджета капчи и картинок YouTube для кабинета', () => {
    const outside = (directive: string) =>
      (prod.split('; ').find((d) => d.startsWith(`${directive} `)) ?? '').match(
        /https:\/\/[^\s;]+/g,
      ) ?? [];
    for (const d of [
      'script-src',
      'style-src',
      'connect-src',
      'img-src',
      'font-src',
      'media-src',
    ]) {
      // обложки скачивает кабинет (fetch), поэтому YouTube — только в connect-src (ADR 0031)
      const allowed = ['https://smartcaptcha.yandexcloud.net'];
      if (d === 'connect-src') allowed.push('https://i.ytimg.com');
      expect(outside(d).filter((h) => !allowed.includes(h))).toEqual([]);
    }
  });

  it('iframe — только капча и плееры уроков', () => {
    const frames = prod.split('; ').find((d) => d.startsWith('frame-src '));
    expect(frames).toBe(
      'frame-src https://smartcaptcha.yandexcloud.net https://vk.com https://vk.ru https://vkvideo.ru https://rutube.ru https://www.youtube-nocookie.com',
    );
  });

  it('в разработке разрешает eval и websocket для перезагрузки', () => {
    const dev = buildCsp('abc', { dev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain('ws:');
    expect(dev).not.toContain('upgrade-insecure-requests');
  });

  it('nonce каждый раз новый и достаточно длинный', () => {
    const a = createNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(a);
  });
});
