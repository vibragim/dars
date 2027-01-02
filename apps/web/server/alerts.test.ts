import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { checkAndAlert, findProblems } from './alerts';
import type { MailMessage } from './mail/mailer';
import {
  beat,
  cabinetProblems,
  databaseAnswers,
  mediaDelayed,
  serviceHealth,
} from './service-status';

let db: Database;
let stop: () => Promise<void>;
beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const [teacher, listener] = await db
    .insert(schema.users)
    .values([{ role: 'teacher' }, { role: 'listener' }])
    .returning({ id: schema.users.id });
  await db.insert(schema.authIdentities).values(
    [
      [teacher!.id, 'lecturer@example.test'],
      [listener!.id, 'listener@example.test'],
    ].map(([userId, email]) => ({
      userId: userId!,
      provider: 'email' as const,
      subject: email!,
      email: email!,
      passwordHash: 'x',
      emailVerifiedAt: new Date(),
    })),
  );
});
afterAll(async () => stop?.());
beforeEach(async () => {
  await db.delete(schema.serviceStatus);
  await db.delete(schema.alerts);
  await db.delete(schema.mediaAssets);
});

const T0 = new Date('2026-12-23T10:00:00Z');
const later = (min: number) => new Date(T0.getTime() + min * 60_000);

describe('состояние служб', () => {
  it('молчащая служба — сбой, отметка возвращает её в строй', async () => {
    const media = async (at: Date) =>
      (await serviceHealth(db, at)).find((s) => s.name === 'media')?.state;
    expect(await media(T0)).toBe('never');
    await beat(db, 'media', { ok: true }, T0);
    expect(await media(later(4))).toBe('ok');
    expect(await media(later(6))).toBe('stale');
    await beat(db, 'media', { ok: false, error: 'Boom' }, later(7));
    expect(await media(later(7))).toBe('failed');
    await beat(db, 'media', { ok: true }, later(8));
    expect(await media(later(8))).toBe('ok');
    expect(await cabinetProblems(db, later(8))).toEqual([]);
    expect(await cabinetProblems(db, later(20))).toEqual(['media']);
  });

  it('копия считается по последней удачной, а не по отметке', async () => {
    await beat(db, 'backup', { ok: true }, T0);
    await beat(db, 'backup', { ok: false }, later(31 * 60));
    const row = (await serviceHealth(db, later(31 * 60))).find((s) => s.name === 'backup');
    expect(row).toMatchObject({ state: 'stale', lastOkAt: T0 });
  });

  it('копия без части файлов: служба жива, но кабинет и письмо об этом говорят', async () => {
    await beat(db, 'backup', { ok: true, error: 'files_failed' }, T0);
    const row = (await serviceHealth(db, later(1))).find((s) => s.name === 'backup');
    expect(row).toMatchObject({ state: 'ok', lastOkAt: T0 });
    expect(await cabinetProblems(db, later(1))).toContain('backup_files');
    expect(await findProblems(db, later(1))).toContain('backup_files');
    await beat(db, 'backup', { ok: true }, later(2));
    expect(await cabinetProblems(db, later(3))).not.toContain('backup_files');
    expect(await findProblems(db, later(3))).not.toContain('backup_files');
  });

  it('файл ждёт, а обработчик не запускали — обработка задерживается', async () => {
    const [u] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
    await db.insert(schema.mediaAssets).values({
      kind: 'audio',
      status: 'uploaded',
      originalName: 'a.mp3',
      mime: 'audio/mpeg',
      sizeBytes: 1,
      storageKey: 'a',
      createdBy: u!.id,
      updatedAt: T0,
    });
    expect(await mediaDelayed(db, later(5))).toBe(false);
    expect(await mediaDelayed(db, later(11))).toBe(true);
  });
});

describe('письмо о сбое', () => {
  const mail = () => {
    const sent: MailMessage[] = [];
    return { sent, mailer: { send: vi.fn(async (m: MailMessage) => void sent.push(m)) } };
  };
  const run = (mailer: { send(m: MailMessage): Promise<void> }, at: Date) =>
    checkAndAlert({ db, mailer, appUrl: 'https://site.test', now: () => at });

  it('уходит преподавателю один раз и только если сбой держится', async () => {
    const { sent, mailer } = mail();
    await beat(db, 'media', { ok: true }, T0);
    expect(await run(mailer, later(1))).toEqual([]);
    expect(await run(mailer, later(6))).toEqual([]); // только началось
    expect(await run(mailer, later(22))).toEqual(['media_down']);
    expect(await run(mailer, later(40))).toEqual([]);
    expect(sent.map((m) => m.to)).toEqual(['lecturer@example.test']);
    expect(sent[0]!.text).toContain('обработка аудио');

    // починили и снова сломалось — новое письмо
    await beat(db, 'media', { ok: true }, later(50));
    await run(mailer, later(51));
    await run(mailer, later(60));
    expect(await run(mailer, later(80))).toEqual(['media_down']);
    expect(sent).toHaveLength(2);
  });

  it('аудио не обработалось из-за сбоя — тоже повод написать; «это не звук» — нет', async () => {
    const [m] = await db
      .insert(schema.mediaAssets)
      .values({
        kind: 'audio',
        status: 'failed',
        processingError: 'not_audio',
        mime: 'audio/mpeg',
        storageKey: 'uploads/failed',
        sizeBytes: 1,
      })
      .returning({ id: schema.mediaAssets.id });
    await db.insert(schema.contentItems).values({
      type: 'lesson',
      format: 'audio',
      slug: 'failed-audio',
      title: { ru: 'Урок' },
      mediaAssetId: m!.id,
    });
    expect(await findProblems(db, T0)).not.toContain('media_failed');
    await db.update(schema.mediaAssets).set({ processingError: 'processing_failed' });
    expect(await findProblems(db, T0)).toContain('media_failed');
    await db.delete(schema.contentItems);
  });

  it('писать некому — письмо не считается отправленным и уйдёт, когда появится почта', async () => {
    const { sent, mailer } = mail();
    const unverified = (at: Date | null) =>
      db.update(schema.authIdentities).set({ emailVerifiedAt: at });
    await unverified(null);
    await beat(db, 'media', { ok: true }, T0);
    await run(mailer, later(6));
    expect(await run(mailer, later(22))).toEqual([]);
    await unverified(T0);
    expect(await run(mailer, later(27))).toEqual(['media_down']);
    expect(sent).toHaveLength(1);
  });

  it('два обработчика вместе пишут одно письмо', async () => {
    const { sent, mailer } = mail();
    await beat(db, 'import', { ok: true }, T0);
    await run(mailer, later(6));
    await Promise.all([run(mailer, later(30)), run(mailer, later(30))]);
    expect(sent).toHaveLength(1);
  });

  it('почта не ушла — попробует снова', async () => {
    const { sent, mailer } = mail();
    await beat(db, 'media', { ok: true }, T0);
    await run(mailer, later(6));
    mailer.send.mockRejectedValueOnce(new Error('smtp'));
    expect(await run(mailer, later(30))).toEqual([]);
    expect(await run(mailer, later(35))).toEqual(['media_down']);
    expect(sent).toHaveLength(1);
  });
});

describe('обрыв связи с базой', () => {
  it('простаивающее соединение оборвалось — процесс жив, следующий запрос проходит', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // несколько соединений сразу, как у работающего сайта
    await Promise.all(Array.from({ length: 8 }, () => db.$client.query('SELECT pg_sleep(0.05)')));
    expect(db.$client.totalCount).toBeGreaterThan(1);
    const { createDb } = await import('@it/db');
    const other = createDb(db.$client.options.connectionString!, { max: 1 });
    await other.$client.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname = current_database()',
    );
    // об обрыве узнаёт каждое соединение по очереди: ждём, пока пул уберёт все
    await vi.waitFor(() => expect(db.$client.totalCount).toBe(0));
    expect(log).toHaveBeenCalled();
    expect(await databaseAnswers(db)).toBe(true);
    await other.$client.end();
    expect(await databaseAnswers(other)).toBe(false);
    log.mockRestore();
  });
});
