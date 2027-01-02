import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { findProblems } from './alerts';
import { cabinetProblems } from './service-status';
import { createSiteUpdates, type SiteUpdates } from './site-updates';

const OLD = '202701010000-aaaaaaa';
const NEW = '202701050000-bbbbbbb';
const NOW = new Date('2027-01-06T10:00:00Z');
let db: Database;
let stop: () => Promise<void>;
let updates: SiteUpdates;
let teacher: string;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  updates = createSiteUpdates(db);
  const [user] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = user!.id;
});
afterAll(async () => stop?.());

const set = (values: Partial<typeof schema.siteUpdate.$inferInsert>) =>
  db.update(schema.siteUpdate).set(values);
beforeEach(async () => {
  await db.delete(schema.auditLog).catch(() => undefined);
  await set({
    auto: true,
    requestedAt: null,
    seenAt: NOW,
    state: 'idle',
    error: null,
    currentVersion: OLD,
    latestVersion: NEW,
  });
});

describe('обновление из кабинета', () => {
  it('строка есть сразу после миграций, обновление само включено', async () => {
    expect(await db.select().from(schema.siteUpdate)).toHaveLength(1);
    await expect(db.insert(schema.siteUpdate).values({ id: 2 })).rejects.toThrow();
  });

  it('видно новую версию и то, что сервер на связи', async () => {
    expect(await updates.get(NOW)).toMatchObject({ server: 'ok', available: true, problem: null });
    await set({ currentVersion: NEW });
    expect((await updates.get(NOW)).available).toBe(false);
    // после возврата номер неизвестен: версию предлагаем снова
    await set({ currentVersion: null });
    expect((await updates.get(NOW)).available).toBe(true);
  });

  it('просьбу принимает, только если есть кому её выполнить', async () => {
    await set({ seenAt: null });
    expect((await updates.get(NOW)).server).toBe('off');
    expect(await updates.request(teacher, NOW)).toEqual({ ok: false, error: 'unavailable' });
    await set({ seenAt: new Date(NOW.getTime() - 3_600_000) });
    expect((await updates.get(NOW)).server).toBe('silent');
    expect(await updates.request(teacher, NOW)).toEqual({ ok: false, error: 'unavailable' });
    await set({ seenAt: NOW, state: 'running' });
    expect(await updates.request(teacher, NOW)).toEqual({ ok: false, error: 'already' });
    await set({ state: 'ok' });
    expect(await updates.request(teacher, NOW)).toEqual({ ok: true });
    expect((await updates.get(NOW)).requested).toBe(true);
  });

  it('выключатель сохраняется и виден в журнале один раз', async () => {
    await updates.setAuto(teacher, false);
    await updates.setAuto(teacher, false);
    expect((await updates.get(NOW)).auto).toBe(false);
    const log = await db.select().from(schema.auditLog);
    expect(
      log.filter((l) => l.action === 'site.update.auto' && l.actorId === teacher),
    ).toHaveLength(1);
  });

  it('о неудаче говорят «Сегодня» и письмо, пока версия не встанет', async () => {
    await set({ state: 'fail', error: 'update_kept' });
    expect((await updates.get(NOW)).problem).toBe('update_kept');
    expect(await cabinetProblems(db, NOW)).toContain('update');
    expect(await findProblems(db, NOW)).toContain('update_failed');
    await set({ currentVersion: NEW });
    expect((await updates.get(NOW)).problem).toBeNull();
    expect(await cabinetProblems(db, NOW)).not.toContain('update');
    expect(await findProblems(db, NOW)).not.toContain('update_failed');
  });

  it('не дозвонились до GitHub — это видно на странице, но не сбой сайта', async () => {
    await set({ state: 'fail', error: 'check', latestVersion: OLD });
    expect((await updates.get(NOW)).problem).toBe('check');
    expect(await findProblems(db, NOW)).not.toContain('update_failed');
  });
});
