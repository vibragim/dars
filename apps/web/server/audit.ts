import type { Database } from '@it/db';
import { schema } from '@it/db';

type Writer = Pick<Database, 'insert'>;

/** Запись в журнал действий. Никогда не передавайте сюда пароли, токены и email. */
export async function audit(
  db: Writer,
  entry: {
    actorId?: string | null;
    action: string;
    entity: string;
    entityId?: string | null;
    ipHash?: string | null;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await db.insert(schema.auditLog).values({
    actorId: entry.actorId ?? null,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    ipHash: entry.ipHash ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}
