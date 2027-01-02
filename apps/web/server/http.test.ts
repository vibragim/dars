import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { clientIp, isSameOrigin, readBody } from './http';

const APP = 'https://lectures.example';
const req = (headers: Record<string, string>, body?: string) =>
  new Request(`${APP}/api/x`, { method: 'POST', headers, ...(body !== undefined ? { body } : {}) });

describe('isSameOrigin', () => {
  it('принимает свой origin и отклоняет чужой', () => {
    expect(isSameOrigin(req({ origin: APP }), APP)).toBe(true);
    expect(isSameOrigin(req({ origin: 'https://evil.example' }), APP)).toBe(false);
    expect(isSameOrigin(req({ origin: 'https://lectures.example.evil.example' }), APP)).toBe(false);
  });
  it('без Origin опирается на Sec-Fetch-Site', () => {
    expect(isSameOrigin(req({ 'sec-fetch-site': 'same-origin' }), APP)).toBe(true);
    expect(isSameOrigin(req({ 'sec-fetch-site': 'cross-site' }), APP)).toBe(false);
    expect(isSameOrigin(req({}), APP)).toBe(false);
  });
});

describe('clientIp', () => {
  it('берёт последний адрес из X-Forwarded-For (его добавил наш прокси)', () => {
    expect(clientIp(req({ 'x-forwarded-for': '1.1.1.1, 10.0.0.5' }))).toBe('10.0.0.5');
  });
});

describe('readBody', () => {
  const schema = z.object({ a: z.string() });
  it('требует JSON', async () => {
    const r = await readBody(req({ 'content-type': 'text/plain' }, 'x'), schema);
    expect(r.ok).toBe(false);
  });
  it('отклоняет большое тело и невалидные данные', async () => {
    const big = await readBody(
      req({ 'content-type': 'application/json' }, JSON.stringify({ a: 'x'.repeat(20_000) })),
      schema,
    );
    expect(big.ok || big.response.status).toBe(413);
    const bad = await readBody(req({ 'content-type': 'application/json' }, '{"a":1}'), schema);
    expect(bad.ok || bad.response.status).toBe(400);
  });
  it('текст с нулевым символом — ошибка запроса: база его не примет', async () => {
    const post = (body: string) =>
      readBody(req({ 'content-type': 'application/json' }, body), schema);
    const nul = await post('{"a":"x\\u0000y"}');
    expect(nul.ok || nul.response.status).toBe(400);
    // обратная черта и буквы «u0000» — обычный текст
    expect((await post('{"a":"x\\\\u0000y"}')).ok).toBe(true);
  });
  it('без Content-Length обрывает чтение, а не копит тело в памяти', async () => {
    let sent = 0;
    let cancelled = false;
    const chunk = new Uint8Array(16_384).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        if (sent > 10_000_000) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request(`${APP}/api/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      duplex: 'half',
    } as RequestInit);
    const r = await readBody(request, schema);
    expect(r.ok || r.response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(200_000);
  });
  it('возвращает данные', async () => {
    const r = await readBody(req({ 'content-type': 'application/json' }, '{"a":"b"}'), schema);
    expect(r).toEqual({ ok: true, data: { a: 'b' } });
  });
});
