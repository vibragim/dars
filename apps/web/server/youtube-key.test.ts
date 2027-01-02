import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { fakeFetch } from '../test/fake-fetch';
import { createYoutubeKey } from './youtube-key';

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
const SECRET = 'test-secret-test-secret-test-secret-1';
const GOOD = 'AIzaTESTtestTESTtestTESTtestTESTtest123';

const google = fakeFetch((url) => {
  const key = url.searchParams.get('key');
  if (key === GOOD) return { status: 200, body: { items: [] } };
  if (key?.startsWith('blocked')) {
    return { status: 403, body: { error: { errors: [{ reason: 'forbidden' }] } } };
  }
  if (key?.startsWith('offline')) return undefined;
  return { status: 400, body: { error: { errors: [{ reason: 'badRequest' }] } } };
});
const make = (over: { secret?: string; envKey?: string } = {}) =>
  createYoutubeKey({ db, secret: SECRET, fetch: google, ...over });

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [u] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = u!.id;
});
afterAll(async () => stop?.());
beforeEach(async () => {
  await db.delete(schema.siteSettings);
});

describe('ключ YouTube из кабинета', () => {
  it('проверяется, хранится зашифрованным и не попадает в журнал', async () => {
    const k = make();
    expect(await k.source()).toBeNull();
    expect(await k.save(teacher, `  ${GOOD}\n`)).toEqual({ ok: true });
    expect(await k.get()).toBe(GOOD);
    expect(await k.source()).toBe('cabinet');
    const dump = JSON.stringify([
      await db.select().from(schema.siteSettings),
      await db.select().from(schema.auditLog),
    ]);
    expect(dump).not.toContain(GOOD);
    expect(dump).toContain('youtube.key.set');
  });

  it('важнее ключа из .env; после удаления снова работает .env', async () => {
    const k = make({ envKey: 'from-env' });
    expect(await k.get()).toBe('from-env');
    await k.save(teacher, GOOD);
    expect(await k.get()).toBe(GOOD);
    await k.remove(teacher);
    expect(await k.get()).toBe('from-env');
    expect(await k.source()).toBe('env');
  });

  it('неверный ключ не сохраняется, причина понятна', async () => {
    const k = make();
    const pad = 'x'.repeat(30);
    expect(await k.save(teacher, 'коротко')).toEqual({ ok: false, error: 'bad_key_format' });
    expect(await k.save(teacher, `wrong${pad}`)).toEqual({ ok: false, error: 'bad_key' });
    expect(await k.save(teacher, `blocked${pad}`)).toEqual({ ok: false, error: 'bad_key' });
    expect(await k.save(teacher, `offline${pad}`)).toEqual({ ok: false, error: 'unavailable' });
    expect(await k.source()).toBeNull();
  });

  it('сменили AUTH_SECRET — ключа как будто нет, сайт не падает', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await make().save(teacher, GOOD);
    expect(await make({ secret: `${SECRET}-new` }).get()).toBeUndefined();
    expect(JSON.stringify(log.mock.calls)).not.toContain(GOOD);
    log.mockRestore();
  });
});
