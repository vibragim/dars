import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { importJournal } from './import-journal';

let db: Database;
let stop: () => Promise<void>;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute));

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [u] = await db.insert(schema.users).values({ role: 'editor' }).returning();
  const [col] = await db
    .insert(schema.collections)
    .values({ kind: 'playlist', slug: 'kniga', title: { ru: 'Книга' } })
    .returning();
  const [rule] = await db
    .insert(schema.importRules)
    .values({
      source: 'youtube_playlist',
      externalId: 'PLabc',
      publishMode: 'draft',
      targetCollectionId: col!.id,
      createdBy: u!.id,
    })
    .returning();
  const [live, gone] = await db
    .insert(schema.contentItems)
    .values([
      { type: 'lesson', format: 'video', slug: 'a', title: { ru: 'Урок' } },
      { type: 'lesson', format: 'video', slug: 'b', title: { ru: 'Удалён' }, deletedAt: at(0) },
    ])
    .returning();
  await db.insert(schema.importLog).values([
    { ruleId: rule!.id, level: 'info', code: 'added', contentItemId: live!.id, createdAt: at(1) },
    { ruleId: rule!.id, level: 'warning', code: 'number_not_found', createdAt: at(2) },
    {
      origin: 'links',
      level: 'info',
      code: 'link_added',
      contentItemId: gone!.id,
      createdAt: at(3),
    },
    {
      origin: 'links',
      level: 'error',
      code: 'not_found',
      detail: 'https://rutube.ru/video/0123456789abcdef0123456789abcdef/',
      createdAt: at(4),
    },
  ]);
});
afterAll(async () => stop?.());

describe('журнал импорта', () => {
  it('новые сверху: синхронизация с плейлистом и импорт по ссылкам вместе', async () => {
    const page = await importJournal(db);
    expect(page.more).toBe(false);
    expect(page.entries.map((e) => [e.origin, e.code])).toEqual([
      ['links', 'not_found'],
      ['links', 'link_added'],
      ['youtube_sync', 'number_not_found'],
      ['youtube_sync', 'added'],
    ]);
    expect(page.entries[3]).toMatchObject({ collection: { title: { ru: 'Книга' } } });
    expect(page.entries[3]!.lesson).not.toBeNull();
    // удалённый урок из журнала не открыть
    expect(page.entries[1]!.lesson).toBeNull();
    expect(page.entries[0]).toMatchObject({ level: 'error', collection: null });
  });

  it('только ошибки и предупреждения', async () => {
    const page = await importJournal(db, { problems: true });
    expect(page.entries.map((e) => e.code)).toEqual(['not_found', 'number_not_found']);
  });

  it('по страницам', async () => {
    const first = await importJournal(db, { pageSize: 3 });
    expect(first.entries).toHaveLength(3);
    expect(first.more).toBe(true);
    const second = await importJournal(db, { pageSize: 3, page: 2 });
    expect(second.entries.map((e) => e.code)).toEqual(['added']);
    expect(second.more).toBe(false);
  });
});
