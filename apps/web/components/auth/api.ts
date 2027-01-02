'use client';

import { noteStudioResponse } from '@/lib/session-ended';

export type ApiResult =
  | { ok: true; data: Record<string, unknown> }
  | {
      ok: false;
      status: number;
      error: string;
      retryAfterSec?: number;
      /** Тело ответа: подробности ошибки для формы (например, какой урок занял ролик). */
      data?: Record<string, unknown>;
    };

/** POST JSON на свой API (same-origin; сервер дополнительно проверяет Origin). */
export async function postJson(url: string, body: unknown, method = 'POST'): Promise<ApiResult> {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      credentials: 'same-origin',
    });
    noteStudioResponse(url, response.status);
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok && data.ok !== false) return { ok: true, data };
    return {
      ok: false,
      status: response.status,
      error: typeof data.error === 'string' ? data.error : 'generic',
      ...(typeof data.retryAfterSec === 'number' ? { retryAfterSec: data.retryAfterSec } : {}),
      data,
    };
  } catch {
    return { ok: false, status: 0, error: 'generic' };
  }
}
