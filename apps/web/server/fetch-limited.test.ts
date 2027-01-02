import { describe, expect, it, vi } from 'vitest';
import { fetchLimited } from './fetch-limited';

/** Тело ответа, которое считает, сколько из него прочитали. */
function countingBody(total: number, chunk = 64 * 1024) {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent >= total) return controller.close();
        const size = Math.min(chunk, total - sent);
        sent += size;
        controller.enqueue(new Uint8Array(size));
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, read: () => sent };
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });
const page = (body = 'ok') =>
  new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });

describe('запрос к площадке', () => {
  it('ответ без Content-Length читается не дальше лимита', async () => {
    const body = countingBody(10 * 1024 * 1024);
    const fetch = vi.fn(async () => new Response(body.stream));
    const r = await fetchLimited(fetch as unknown as typeof globalThis.fetch, 'https://a.ru/', {
      maxBytes: 100 * 1024,
    });
    expect(r.status).toBe(0);
    expect(body.read()).toBeLessThanOrEqual(100 * 1024 + 64 * 1024);
  });

  it('перенаправления по умолчанию не принимаются', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      return page();
    });
    const r = await fetchLimited(fetch as unknown as typeof globalThis.fetch, 'https://a.ru/');
    expect(r).toMatchObject({ status: 200, body: 'ok' });
  });

  it('перенаправление внутри разрешённых сайтов — не больше трёх переходов', async () => {
    const hops: Record<string, Response> = {
      'https://vkvideo.ru/video_ext.php?oid=1&id=2': redirect(
        'https://vk.ru/video_ext.php?oid=1&id=2',
      ),
      'https://vk.ru/video_ext.php?oid=1&id=2': redirect('/video_ext.php?oid=1&id=2&r=1', 301),
      'https://vk.ru/video_ext.php?oid=1&id=2&r=1': redirect('https://m.vk.com/video_ext.php?x=1'),
      'https://m.vk.com/video_ext.php?x=1': page('страница'),
    };
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return hops[url] ?? new Response(null, { status: 404 });
    });
    const r = await fetchLimited(
      fetch as unknown as typeof globalThis.fetch,
      'https://vkvideo.ru/video_ext.php?oid=1&id=2',
      { redirectHosts: ['vk.com', 'vk.ru', 'vkvideo.ru'] },
    );
    expect(r).toMatchObject({ status: 200, body: 'страница' });
    expect(fetch).toHaveBeenCalledTimes(4);

    // четвёртый переход — уже нет
    const loop = vi.fn(async () => redirect('https://vk.com/again'));
    const looped = await fetchLimited(
      loop as unknown as typeof globalThis.fetch,
      'https://vk.com/start',
      { redirectHosts: ['vk.com'] },
    );
    expect(looped.status).toBe(0);
    expect(loop).toHaveBeenCalledTimes(4);
  });

  it('на чужой сайт, по http, с другим портом или с логином — не переходим', async () => {
    for (const location of [
      'https://evil.example/x',
      'https://vk.com.evil.example/x',
      'http://vk.com/x',
      'https://vk.com:8443/x',
      'https://user@vk.com/x',
      '',
    ]) {
      const fetch = vi.fn(async (url: string) =>
        url === 'https://vk.com/start' ? redirect(location) : page('чужое'),
      );
      const r = await fetchLimited(
        fetch as unknown as typeof globalThis.fetch,
        'https://vk.com/start',
        { redirectHosts: ['vk.com'] },
      );
      expect(r.status, location).toBe(0);
      expect(fetch, location).toHaveBeenCalledTimes(1);
    }
  });
});
