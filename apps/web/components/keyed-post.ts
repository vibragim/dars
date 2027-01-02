'use client';

import { postJson, type ApiResult } from '@/components/auth/api';
import { dropKey, requestKey } from '@/lib/request-key';

/**
 * Создать запись с ключом формы (ADR 0022). Ключ мог остаться в этой вкладке от
 * другого человека (вышел один, вошёл другой) — тогда берём новый и отправляем ещё раз.
 */
export async function postWithKey(
  url: string,
  form: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  const send = () => postJson(url, { ...body, key: requestKey(form) });
  const first = await send();
  if (first.ok || first.error !== 'key_taken') return first;
  dropKey(form);
  return send();
}
