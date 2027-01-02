import { sql } from 'drizzle-orm';
import type { Database } from '@it/db';

type Runner = Pick<Database, 'execute'>;

/**
 * Ключи сравнения текстов — так, как их сравнивает уникальный индекс в базе
 * (lower(text)). toLocaleLowerCase в коде сравнивает иначе: для базы «İ» и
 * «i» — одна буква, и совпадение всплыло бы ошибкой базы вместо подсказки.
 */
export async function lowerKeys(db: Runner, texts: readonly string[]): Promise<string[]> {
  if (texts.length === 0) return [];
  const { rows } = await db.execute<{ k: string }>(sql`
    SELECT lower(t) AS k
      FROM unnest(ARRAY[${sql.join(
        texts.map((t) => sql`${t}::text`),
        sql`, `,
      )}]) WITH ORDINALITY AS u(t, n)
     ORDER BY n`);
  return rows.map((r) => r.k);
}

/** Номер первого ключа, который уже встречался раньше; -1 — повторов нет. */
export function firstRepeat(keys: readonly string[]): number {
  const seen = new Set<string>();
  for (const [i, key] of keys.entries()) {
    if (seen.has(key)) return i;
    seen.add(key);
  }
  return -1;
}
