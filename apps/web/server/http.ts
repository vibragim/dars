import 'server-only';
import type { z } from 'zod';
import { readLimited } from './fetch-limited';

/**
 * Защита от CSRF для POST-обработчиков: запрос должен прийти с нашего
 * origin (заголовок Origin, а при его отсутствии — Sec-Fetch-Site).
 * Дополняет SameSite=Lax у cookie сессии.
 */
export function isSameOrigin(request: Request, appUrl: string): boolean {
  const origin = request.headers.get('origin');
  if (origin) return origin === new URL(appUrl).origin;
  return request.headers.get('sec-fetch-site') === 'same-origin';
}

/** IP клиента. За Caddy доверяем только последнему значению X-Forwarded-For. */
export function clientIp(request: Request): string {
  return ipFrom(request.headers);
}

/** То же для страниц: у них есть только заголовки. */
export function ipFrom(headers: Pick<Headers, 'get'>): string {
  const last = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  return last || headers.get('x-real-ip') || '0.0.0.0';
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('Cache-Control', 'no-store');
  return Response.json(data, { ...init, headers });
}

export function error(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return json({ ok: false, error: code, ...extra }, { status });
}

/** Читает JSON-тело (по умолчанию до 16 КБ) и валидирует схемой Zod. */
export async function readBody<T extends z.ZodType>(
  request: Request,
  schema: T,
  maxLength = 16_384,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: Response }> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return { ok: false, response: error(415, 'unsupported_media_type') };
  }
  // Читаем не больше предела: без Content-Length тело любого размера легло бы в
  // память целиком. Знак в UTF-8 занимает до 4 байт (в JSON кириллица — 2).
  const bytes = await readLimited(request, maxLength * 4);
  if (!bytes) return { ok: false, response: error(413, 'payload_too_large') };
  const text = new TextDecoder().decode(bytes);
  if (text.length > maxLength) return { ok: false, response: error(413, 'payload_too_large') };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, response: error(400, 'invalid_json') };
  }
  // текст с нулевым символом Postgres не сохранит: это ошибка запроса, а не сервера
  if (/(?<!\\)(?:\\\\)*\\u0000/.test(text)) {
    return { ok: false, response: error(400, 'invalid_input') };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, response: error(400, 'invalid_input') };
  return { ok: true, data: parsed.data };
}
