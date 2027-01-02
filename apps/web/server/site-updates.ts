import { and, eq, ne } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { audit } from './audit';

const { siteUpdate } = schema;

/** Сервер отмечается раз в минуту; дольше молчит — кнопка «Обновить» ничего не сделает. */
const SILENT_MS = 30 * 60_000;

export type SiteUpdateView = {
  /** off — обновлениями занимается не сервер; silent — занимался, но перестал отмечаться. */
  server: 'ok' | 'off' | 'silent';
  auto: boolean;
  /** Нажали «Обновить», сервер ещё не взялся. */
  requested: boolean;
  running: boolean;
  step: string | null;
  /** Код неудачи, если она ещё важна: версия с тех пор не встала. */
  problem: string | null;
  current: string | null;
  latest: string | null;
  available: boolean;
  checkedAt: string | null;
};

/**
 * Обновление сайта из кабинета (ADR 0036). Сайт только оставляет просьбу в базе:
 * что и откуда поставить, решает сервер (deploy/site.sh tick). Права
 * (settings.manage) проверяет вызывающий код.
 */
export function createSiteUpdates(db: Database) {
  async function get(now = new Date()): Promise<SiteUpdateView> {
    const [row] = await db.select().from(siteUpdate);
    const { currentVersion: current = null, latestVersion: latest = null } = row ?? {};
    // номера начинаются с даты, поэтому сравниваются как строки
    const available = latest !== null && latest > (current ?? '');
    const failed = row?.state === 'fail' && (available || row.error === 'check');
    return {
      server: !row?.seenAt
        ? 'off'
        : now.getTime() - row.seenAt.getTime() > SILENT_MS
          ? 'silent'
          : 'ok',
      auto: row?.auto ?? false,
      requested: row?.requestedAt != null,
      running: row?.state === 'running',
      step: row?.state === 'running' ? row.step : null,
      problem: failed ? (row.error ?? 'other') : null,
      current,
      latest,
      available,
      checkedAt: row?.checkedAt?.toISOString() ?? null,
    };
  }
  return {
    get,
    async setAuto(actorId: string, auto: boolean): Promise<{ ok: true }> {
      await db.transaction(async (tx) => {
        const changed = await tx
          .update(siteUpdate)
          .set({ auto })
          .where(ne(siteUpdate.auto, auto))
          .returning({ id: siteUpdate.id });
        if (changed.length > 0) {
          const entry = { actorId, action: 'site.update.auto', entity: 'site' };
          await audit(tx, { ...entry, after: { auto } });
        }
      });
      return { ok: true };
    },
    /** «Проверить и обновить сейчас»: сервер заберёт просьбу в течение минуты. */
    async request(
      actorId: string,
      now = new Date(),
    ): Promise<{ ok: true } | { ok: false; error: 'unavailable' | 'already' }> {
      if ((await get(now)).server !== 'ok') return { ok: false, error: 'unavailable' };
      return db.transaction(async (tx) => {
        const taken = await tx
          .update(siteUpdate)
          .set({ requestedAt: now })
          .where(and(eq(siteUpdate.id, 1), ne(siteUpdate.state, 'running')))
          .returning({ id: siteUpdate.id });
        if (taken.length === 0) return { ok: false, error: 'already' } as const;
        await audit(tx, { actorId, action: 'site.update.request', entity: 'site' });
        return { ok: true } as const;
      });
    },
  };
}

export type SiteUpdates = ReturnType<typeof createSiteUpdates>;
