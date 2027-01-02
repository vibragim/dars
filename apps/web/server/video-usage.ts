import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { LocalizedText } from '@it/shared';
import { externalIdOf, parseVideoLink, refKey, type Platform, type VideoRef } from './video-links';

const { contentItems } = schema;

/** Урок, в котором ролик уже есть. */
export type OnSite = {
  id: string;
  title: LocalizedText;
  /** Урок удалён (адрес ролика за ним остаётся: второй урок из того же ролика не создать). */
  deleted: boolean;
  deletedAt: Date | null;
  /** Ролик — плеер VK или Rutube у этого урока, а не сам урок. */
  player: boolean;
};

/**
 * Одна очередь на ролик до конца транзакции: импорт и правка плеера (или две
 * правки) не добавят один ролик дважды. Брать первой блокировкой в транзакции
 * и затем заново проверить videosOnSite — уже внутри неё. Это работает при
 * READ COMMITTED (уровень по умолчанию): каждый запрос после блокировки видит
 * то, что успели записать другие. При REPEATABLE READ снимок брался бы раньше.
 */
export async function lockVideo(tx: Pick<Database, 'execute'>, ref: VideoRef): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`video:${refKey(ref)}`}))`);
}

/**
 * Где на сайте уже есть эти ролики: уроком или плеером VK/Rutube у другого
 * (не удалённого) урока. Ключ — refKey ролика. Удалённый урок по умолчанию
 * тоже считается: адрес ролика остаётся за ним, второй урок из того же ролика
 * не создать. activeOnly — только не удалённые (для плеера: его можно взять у
 * удалённого урока).
 */
export async function videosOnSite(
  db: Pick<Database, 'select'>,
  refs: readonly VideoRef[],
  options: { exceptLesson?: string; activeOnly?: boolean } = {},
): Promise<Map<string, OnSite>> {
  const found = new Map<string, OnSite>();
  if (refs.length === 0) return found;
  const except = options.exceptLesson ? [ne(contentItems.id, options.exceptLesson)] : [];
  const active = options.activeOnly ? [isNull(contentItems.deletedAt)] : [];

  const bySource = (['youtube', 'rutube', 'vk'] as const satisfies readonly Platform[]).flatMap(
    (platform) => {
      const ids = refs.filter((r) => r.platform === platform).map(externalIdOf);
      return ids.length
        ? [and(eq(contentItems.source, platform), inArray(contentItems.externalId, ids))]
        : [];
    },
  );
  const lessons = await db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      source: contentItems.source,
      externalId: contentItems.externalId,
      deletedAt: contentItems.deletedAt,
    })
    .from(contentItems)
    .where(and(or(...bySource), ...except, ...active));
  for (const l of lessons) {
    found.set(`${l.source}:${l.externalId}`, {
      id: l.id,
      title: l.title,
      deleted: l.deletedAt !== null,
      deletedAt: l.deletedAt,
      player: false,
    });
  }

  // Плееры других уроков. LIKE — только грубый отбор (порядок параметров в
  // адресе VK бывает разный); совпадение проверяет тот же разбор, что у ссылок.
  // Ролик удалённого урока может быть плеером действующего — тогда важнее он.
  const liveLesson = (key: string) => found.has(key) && !found.get(key)!.deleted;
  const players = refs.filter(
    (r): r is Exclude<VideoRef, { platform: 'youtube' }> =>
      r.platform !== 'youtube' && !liveLesson(refKey(r)),
  );
  if (players.length === 0) return found;
  const patterns = players.map((r) =>
    r.platform === 'rutube' ? `%/play/embed/${r.id}%` : `%oid=${r.owner}%`,
  );
  const rows = await db
    .select({ id: contentItems.id, title: contentItems.title, embedUrl: contentItems.embedUrl })
    .from(contentItems)
    .where(
      and(
        isNotNull(contentItems.embedUrl),
        isNull(contentItems.deletedAt),
        sql`${contentItems.embedUrl} LIKE ANY (${sql.param(patterns)}::text[])`,
        ...except,
      ),
    );
  const wanted = new Set(players.map(refKey));
  for (const row of rows) {
    const parsed = parseVideoLink(row.embedUrl ?? '');
    if (!parsed.ok || !wanted.has(refKey(parsed.ref)) || liveLesson(refKey(parsed.ref))) continue;
    found.set(refKey(parsed.ref), {
      id: row.id,
      title: row.title,
      deleted: false,
      deletedAt: null,
      player: true,
    });
  }
  return found;
}
