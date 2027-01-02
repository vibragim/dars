import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../test/memory-storage';
import { contentDisposition, serveObject } from './serve-object';

/** Имя файла, которое увидит браузер: из filename* (RFC 8187). */
const savedName = (header: string) =>
  decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)![1]!);

describe('имя скачанного файла', () => {
  it('расширение по проверенному содержимому всегда на месте, даже у длинного названия', () => {
    const title = 'Конспект лекции '.padEnd(196, 'x') + '.exe';
    const header = contentDisposition('attachment', title, 'pdf', 'konspekt-lekcii');
    const name = savedName(header);
    expect(name.endsWith('.pdf')).toBe(true);
    expect(Array.from(name.slice(0, -'.pdf'.length)).length).toBeLessThanOrEqual(150);
    expect(header).toMatch(/^attachment; filename="konspekt-lekcii\.pdf"; filename\*=UTF-8''/);
  });

  it('эмодзи на границе не ломает заголовок', () => {
    const header = contentDisposition('inline', 'а'.repeat(149) + '📖 Книга', 'pdf', 'kniga');
    expect(savedName(header)).toBe('а'.repeat(149) + '📖.pdf');
  });

  it('управляющие и невидимые символы, кавычки и разделители пути не попадают в имя', () => {
    const header = contentDisposition(
      'attachment',
      'Глава\u202Efdp.exe\r\nX-Evil: 1 "a" \\b/c\u200B<d>:e|f?g*',
      'docx',
      'glava',
    );
    // переводов строк нет, кавычки — только вокруг латинского запасного имени
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.split('"')).toHaveLength(3);
    const name = savedName(header);
    expect(name).toBe('Главаfdp.exe X-Evil 1 a b c d e f g.docx');
  });

  it('точки и пробелы в конце названия убираются: расширение не прячется', () => {
    expect(savedName(contentDisposition('inline', 'Книга . . .  ', 'pdf', 'kniga'))).toBe(
      'Книга.pdf',
    );
  });

  it('без названия — латинское имя из запасного варианта или «file»', () => {
    expect(savedName(contentDisposition('inline', ' \u202E ', 'pdf', 'kniga'))).toBe('kniga.pdf');
    expect(contentDisposition('inline', '', 'pdf', 'книга')).toBe(
      `inline; filename="file.pdf"; filename*=UTF-8''file.pdf`,
    );
  });
});

describe('повторное открытие того же файла', () => {
  const request = (headers: Record<string, string> = {}) =>
    new Request('http://localhost:3000/media/file/x', { headers });

  it('If-None-Match с тем же ETag — 304 без тела и без чтения файла', async () => {
    const s = createMemoryStorage();
    s.objects.set('k', new TextEncoder().encode('%PDF-1.7 big book'));
    const first = await serveObject(request(), s, 'k', { 'Cache-Control': 'private, no-cache' });
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^".+"$/);

    const get = vi.spyOn(s, 'get');
    for (const header of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      const again = await serveObject(request({ 'if-none-match': header }), s, 'k', {
        'Cache-Control': 'private, no-cache',
      });
      expect(again.status).toBe(304);
      expect(again.body).toBeNull();
      expect(again.headers.get('etag')).toBe(etag);
      expect(again.headers.get('cache-control')).toBe('private, no-cache');
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('другой ETag или изменённый файл — 200 с телом', async () => {
    const s = createMemoryStorage();
    s.objects.set('k', new TextEncoder().encode('old'));
    const etag = (await serveObject(request(), s, 'k', {})).headers.get('etag')!;
    s.objects.set('k', new TextEncoder().encode('new content'));
    const res = await serveObject(request({ 'if-none-match': etag }), s, 'k', {});
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('new content');
  });

  it('файла уже нет — 404 и при If-None-Match', async () => {
    const res = await serveObject(
      request({ 'if-none-match': '"x"' }),
      createMemoryStorage(),
      'gone',
      {},
    );
    expect(res.status).toBe(404);
  });
});
