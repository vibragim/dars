import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch as matches } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';
import { config, proxy } from './proxy';

describe('защита страниц (proxy)', () => {
  const prefetch = { 'next-router-prefetch': '1', purpose: 'prefetch' };

  it('заранее загруженная страница проходит ту же проверку, что и открытая', () => {
    for (const headers of [{}, prefetch]) {
      expect(matches({ config, nextConfig: {}, url: '/questions?q=x', headers })).toBe(true);
    }
    expect(matches({ config, nextConfig: {}, url: '/_next/static/a.js' })).toBe(false);
    // с CSP страницы обработчик PDF не смог бы запустить декодеры картинок (WebAssembly)
    expect(matches({ config, nextConfig: {}, url: '/pdfjs/1/pdf.worker.min.mjs' })).toBe(false);
  });

  it('испорченный «%» в адресе API и файлов — 400, а остальные запросы к ним идут мимо', () => {
    for (const url of ['/api/lessons/%E0%A4%A', '/media/audio/%ZZ']) {
      expect(matches({ config, nextConfig: {}, url })).toBe(true);
      expect(proxy(new NextRequest(`http://localhost:3000${url}`)).status).toBe(400);
    }
    const ok = proxy(new NextRequest('http://localhost:3000/media/audio/%D0%B0.mp3'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-security-policy')).toBeNull();
    for (const url of ['/api/studio/uploads/1', '/media/audio/a.mp3']) {
      expect(matches({ config, nextConfig: {}, url })).toBe(false);
    }
  });

  it('у страницы есть CSP; нулевой символ в адресе — 400', () => {
    const page = proxy(new NextRequest('http://localhost:3000/', { headers: prefetch }));
    expect(page.headers.get('content-security-policy')).toContain("'nonce-");
    expect(proxy(new NextRequest('http://localhost:3000/search?q=%00')).status).toBe(400);
  });
});
