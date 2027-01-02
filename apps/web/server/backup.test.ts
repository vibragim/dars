import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import {
  backupFrom,
  directoryTarget,
  expired,
  isEmptyDatabase,
  nextBackupAt,
  restoreDump,
  restoreFiles,
  runBackup,
  type BackupTarget,
} from './backup';

let db: Database;
let url: string;
let stop: () => Promise<void>;
let dir: string;
beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  url = db.$client.options.connectionString!;
  dir = await mkdtemp(join(tmpdir(), 'backup-test-'));
});
afterAll(async () => {
  await stop?.();
  await rm(dir, { recursive: true, force: true });
});

const databases = async () =>
  (await db.$client.query('SELECT datname FROM pg_database ORDER BY 1')).rows.map((r) => r.datname);

describe('резервная копия', () => {
  it('база и файлы копируются, проверяются и восстанавливаются', async () => {
    await db.insert(schema.users).values([{ role: 'teacher' }, { role: 'listener' }]);
    const storage = createMemoryStorage();
    storage.objects.set('audio/a.mp3', new Uint8Array([1, 2, 3]));
    const target = directoryTarget(join(dir, 'one'));
    const first = await runBackup({ databaseUrl: url, target, storage });
    expect(first.rows).toContain('users=2');
    expect(first.newFiles).toBe(1);
    // временная база для пробы не осталась
    expect((await databases()).filter((n) => n.startsWith('backup_check'))).toEqual([]);

    // второй раз файл не копируется заново
    const second = await runBackup({
      databaseUrl: url,
      target,
      storage,
      now: () => new Date(Date.now() + 1000),
    });
    expect(second.newFiles).toBe(0);

    await db.$client.query('CREATE DATABASE restored');
    const there = new URL(url);
    there.pathname = '/restored';
    expect(await isEmptyDatabase(there.toString())).toBe(true);
    const path = join(dir, 'x.dump');
    await target.fetch(first.key, path);
    expect(await restoreDump(there.toString(), path)).toBe(first.rows);
    expect(await isEmptyDatabase(there.toString())).toBe(false);
  });

  it('нечитаемый файл не мешает остальным, удалённый во время копии — не сбой', async () => {
    const storage = createMemoryStorage();
    for (const n of ['a', 'b', 'c', 'd']) storage.objects.set(`audio/${n}`, new Uint8Array([1]));
    const target = directoryTarget(join(dir, 'unreadable'));
    let healed = false;
    const flaky = {
      ...storage,
      downloadToFile: async (...args: Parameters<typeof storage.downloadToFile>) => {
        if (args[0] === 'audio/b' && !healed) throw new Error('volume offline');
        if (args[0] === 'audio/c') {
          storage.objects.delete('audio/c');
          throw new Error('NoSuchKey');
        }
        return storage.downloadToFile(...args);
      },
    };
    const run = (ms: number) =>
      runBackup({
        databaseUrl: url,
        target,
        storage: flaky,
        now: () => new Date(Date.now() + ms),
      });
    expect(await run(0)).toMatchObject({ newFiles: 2, failedFiles: 1 });
    expect([...(await target.list('files/')).keys()].sort()).toEqual([
      'files/audio/a',
      'files/audio/d',
    ]);
    healed = true;
    expect(await run(2000)).toMatchObject({ newFiles: 1, failedFiles: 0 });
  });

  it('испорченная копия не считается сделанной и удаляется', async () => {
    const root = join(dir, 'bad');
    const good = directoryTarget(root);
    const broken: BackupTarget = {
      ...good,
      fetch: async (_key, path) => {
        await writeFile(path, 'обрыв');
      },
    };
    await expect(runBackup({ databaseUrl: url, target: broken, storage: null })).rejects.toThrow(
      'pg_restore',
    );
    expect((await good.list('')).size).toBe(0);
    expect((await databases()).filter((n) => n.startsWith('backup_check'))).toEqual([]);
  });

  it('остатки прерванной копии не видны среди готовых и убираются следующей', async () => {
    const root = join(dir, 'cut');
    const target = directoryTarget(root);
    const old = Date.now() - 7 * 3_600_000;
    await db.$client.query('CREATE DATABASE backup_check_0123456789abcdef0123456789abcdef');
    await db.$client.query(`CREATE DATABASE backup_check_${old}_aaaaaaaa`);
    const fresh = `backup_check_${Date.now()}_bbbbbbbb`; // соседняя копия ещё идёт
    await db.$client.query(`CREATE DATABASE ${fresh}`);
    const name = (at: number) =>
      `${new Date(at).toISOString().slice(0, 19).replace(/:/g, '-')}.dump`;
    await mkdir(join(root, 'unchecked'), { recursive: true });
    for (const n of [name(old), `${name(old)}.part`, name(Date.now())]) {
      await writeFile(join(root, 'unchecked', n), 'обрыв');
    }
    const work = await mkdtemp(join(tmpdir(), 'backup-'));
    await utimes(work, old / 1000, old / 1000);

    expect((await target.list('db/')).size).toBe(0);
    const r = await runBackup({
      databaseUrl: url,
      target,
      storage: null,
      now: () => new Date(Date.now() + 5000),
    });
    expect([...(await target.list('db/')).keys()]).toEqual([r.key]);
    expect((await target.list('unchecked/')).size).toBe(1);
    expect((await databases()).filter((n) => n.startsWith('backup_check'))).toEqual([fresh]);
    await expect(utimes(work, 1, 1)).rejects.toThrow('ENOENT');
    await db.$client.query(`DROP DATABASE ${fresh}`);
  });

  it('файлы, которые не вернулись с первого раза, возвращаются повтором', async () => {
    const target = directoryTarget(join(dir, 'files-again'));
    const source = join(dir, 'source');
    await writeFile(source, 'abc');
    for (const n of ['a', 'b', 'c']) await target.put(`files/uploads/${n}`, source);
    const storage = createMemoryStorage();
    const flaky = {
      ...storage,
      uploadFile: async (...args: Parameters<typeof storage.uploadFile>) => {
        if (args[0] === 'uploads/b') throw new Error('связь оборвалась');
        return storage.uploadFile(...args);
      },
    };
    expect(await restoreFiles(target, flaky)).toEqual({ restored: 2, failed: 1 });
    expect(await restoreFiles(target, storage)).toEqual({ restored: 1, failed: 0 });
    expect(await restoreFiles(target, storage)).toEqual({ restored: 0, failed: 0 });
    expect([...storage.objects.keys()].sort()).toEqual(['uploads/a', 'uploads/b', 'uploads/c']);
  });

  it('старые копии: две недели подряд и по одной за месяц', () => {
    const day = (i: number) => new Date(Date.UTC(2026, 11, 31) - i * 86_400_000);
    const keys = Array.from(
      { length: 100 },
      (_, i) => `db/${day(i).toISOString().slice(0, 10)}T00-00-00.dump`,
    );
    const gone = new Set(expired(keys));
    const kept = keys.filter((k) => !gone.has(k));
    expect(kept).toHaveLength(14 + 3); // 14 дней декабря, затем ноябрь, октябрь, сентябрь
    expect(kept.slice(0, 14)).toEqual(keys.slice(0, 14));
  });

  it('копий старше полугода не бывает: в них остались бы удалённые аккаунты', () => {
    const day = (i: number) => new Date(Date.UTC(2027, 5, 30) - i * 86_400_000);
    const keys = Array.from(
      { length: 500 },
      (_, i) => `db/${day(i).toISOString().slice(0, 10)}T00-00-00.dump`,
    );
    const gone = new Set(expired(keys));
    const oldest = keys.filter((k) => !gone.has(k)).at(-1);
    expect(oldest).toBe('db/2027-01-31T00-00-00.dump');
  });

  it('много копий за один день не вытесняют прошлые дни', () => {
    const past = Array.from({ length: 14 }, (_, i) => `db/2026-12-${13 + i}T00-00-00.dump`);
    const today = Array.from(
      { length: 20 },
      (_, i) => `db/2026-12-27T${String(i).padStart(2, '0')}-30-00.dump`,
    );
    const gone = new Set(expired([...past, ...today]));
    expect(past.filter((k) => gone.has(k))).toEqual([past[0]]); // четырнадцатый день — сегодня
    expect(today.filter((k) => !gone.has(k))).toEqual(today.slice(-3));
  });

  it('хранилище файлов не отвечает: лишние копии базы не копятся, прошлые дни целы', async () => {
    const root = join(dir, 'outage');
    const target = directoryTarget(root);
    const storage = {
      ...createMemoryStorage(),
      list: async () => Promise.reject(new Error('хранилище молчит')),
    };
    const at = (iso: string) =>
      runBackup({ databaseUrl: url, target, storage, now: () => new Date(iso) });
    for (const time of ['26T00:00', '27T00:00', '27T00:30', '27T01:00', '27T01:30', '27T02:00']) {
      await expect(at(`2026-12-${time}:00Z`)).rejects.toThrow('хранилище молчит');
    }
    const kept = [...(await target.list('db/')).keys()].sort();
    expect(kept.map((k) => k.slice(3, 19))).toEqual([
      '2026-12-26T00-00',
      '2026-12-27T01-00',
      '2026-12-27T01-30',
      '2026-12-27T02-00',
    ]);
    // копию читает только тот, от чьего имени работает служба
    expect((await stat(join(root, kept[0]!))).mode & 0o777).toBe(0o600);
    expect((await stat(join(root, 'db'))).mode & 0o777).toBe(0o700);
  });

  it('пропущенную ночь догоняет сразу, иначе ждёт следующей', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    expect(nextBackupAt(null, now)).toEqual(now);
    expect(nextBackupAt(new Date('2026-12-22T00:00:00Z'), now) <= now).toBe(true);
    expect(nextBackupAt(new Date('2026-12-23T00:05:00Z'), now)).toEqual(
      new Date('2026-12-24T00:00:00Z'),
    );
  });

  it('копия делается каждую ночь, а не через ночь', () => {
    // служба смотрит на часы раз в минуту и отмечает копию через пару минут после начала
    const nights: string[] = [];
    let last: Date | null = new Date('2026-12-20T00:02:00Z');
    for (let m = 0; m < 5 * 24 * 60; m++) {
      const now = new Date(Date.UTC(2026, 11, 20, 0, 3 + m));
      if (nextBackupAt(last, now) > now) continue;
      nights.push(now.toISOString().slice(0, 16));
      last = new Date(now.getTime() + 2 * 60_000);
    }
    expect(nights).toEqual([
      '2026-12-21T00:00',
      '2026-12-22T00:00',
      '2026-12-23T00:00',
      '2026-12-24T00:00',
      '2026-12-25T00:00',
    ]);
  });

  it('копия в то же хранилище, где лежат сами файлы, не принимается', () => {
    const s3 = (p: string) => ({
      [`${p}ENDPOINT`]: 'http://s3',
      [`${p}BUCKET`]: 'media',
      [`${p}ACCESS_KEY`]: 'a',
      [`${p}SECRET_KEY`]: 'b',
    });
    expect(backupFrom({ ...s3('S3_'), ...s3('BACKUP_S3_') })).toContain('то же хранилище');
    expect(backupFrom(s3('S3_'))).toContain('Не задано');
    expect(() => directoryTarget('/tmp/x').remove('../etc/passwd')).toThrow('bad key');
  });
});
