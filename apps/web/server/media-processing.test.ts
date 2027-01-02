import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import {
  cleanWorkDirs,
  MediaRejected,
  normalizeAudio,
  playbackKeyFor,
  probe,
  processNext,
} from './media-processing';

const dir = mkdtempSync(join(tmpdir(), 'media-test-'));
/** Тихий синус 3 с с тегом «место записи» — как запись с телефона. */
function makeMp3(name = 'quiet.mp3', seconds = 3): string {
  const path = join(dir, name);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-af',
    'volume=0.05',
    '-ac',
    '2',
    '-metadata',
    'location=+55.75+037.61/',
    '-metadata',
    'title=секрет',
    path,
  ]);
  return path;
}
const streams = (path: string) =>
  JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      path,
    ]).toString(),
  ) as { streams: Array<Record<string, unknown>>; format: { tags?: Record<string, string> } };
/** Интегральная громкость, LUFS (фильтр ebur128 пишет сводку в stderr). */
function loudness(path: string): number {
  const r = spawnSync('ffmpeg', [
    '-hide_banner',
    '-nostdin',
    '-i',
    path,
    '-af',
    'ebur128=framelog=quiet',
    '-f',
    'null',
    '-',
  ]);
  const m = r.stderr.toString().match(/I:\s+(-?[\d.]+) LUFS/g);
  return Number(m!.at(-1)!.match(/-?[\d.]+/)![0]);
}

describe('обработка звука', () => {
  it('выравнивает громкость, делает AAC моно 44,1 кГц и убирает метаданные', async () => {
    const out = join(dir, 'out.m4a');
    const duration = await normalizeAudio(makeMp3(), out);
    expect(duration).toBe(3);
    const info = streams(out);
    expect(info.streams).toHaveLength(1);
    expect(info.streams[0]).toMatchObject({ codec_name: 'aac', channels: 1, sample_rate: '44100' });
    expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/секрет|55\.75/);
    // тихий исходник (около -35 LUFS) выровнен к -16 LUFS
    expect(loudness(makeMp3('q2.mp3'))).toBeLessThan(-28);
    expect(Math.abs(loudness(out) + 16)).toBeLessThan(1.5);
  });

  it('текстовый файл и ffconcat со ссылкой на файл сервера отклоняются', async () => {
    const text = join(dir, 'a.mp3');
    writeFileSync(text, 'не звук');
    await expect(normalizeAudio(text, join(dir, 'x.m4a'))).rejects.toBeInstanceOf(MediaRejected);
    const evil = join(dir, 'evil.mp3');
    writeFileSync(evil, 'ffconcat version 1.0\nfile /etc/passwd\n');
    await expect(probe(evil)).rejects.toBeInstanceOf(MediaRejected);
  });
});

describe('очередь обработки', () => {
  let db: Database;
  let stop: () => Promise<void>;
  const storage = createMemoryStorage();
  let clock = new Date('2026-12-22T10:00:00Z');
  const now = () => clock;

  beforeAll(async () => {
    ({ db, stop } = await startTestDb());
  });
  afterAll(async () => stop?.());

  async function queued(key: string, data: Uint8Array) {
    storage.objects.set(key, data);
    const [row] = await db
      .insert(schema.mediaAssets)
      .values({ kind: 'audio', storageKey: key, mime: 'audio/mpeg', sizeBytes: data.byteLength })
      .returning({ id: schema.mediaAssets.id });
    return row!.id;
  }
  const asset = async (id: string) =>
    (await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)))[0]!;

  it('готовый файл появляется в хранилище, длительность урока проставляется', async () => {
    const id = await queued('uploads/ok', new Uint8Array(readFileSync(makeMp3('ok.mp3'))));
    await db.insert(schema.contentItems).values({
      type: 'lesson',
      format: 'audio',
      slug: 'audio-ok',
      title: { ru: 'Урок' },
      mediaAssetId: id,
    });
    expect(await processNext({ db, storage, now })).toBe(true);
    expect(await asset(id)).toMatchObject({
      status: 'ready',
      playbackKey: playbackKeyFor(id),
      durationSec: 3,
      processingError: null,
    });
    expect(storage.objects.get(playbackKeyFor(id))?.byteLength).toBeGreaterThan(1000);
    expect((await asset(id)).playbackBytes).toBe(
      storage.objects.get(playbackKeyFor(id))?.byteLength,
    );
    const [item] = await db
      .select({ d: schema.contentItems.durationSec })
      .from(schema.contentItems)
      .where(eq(schema.contentItems.slug, 'audio-ok'));
    expect(item!.d).toBe(3);
    expect(await processNext({ db, storage, now })).toBe(false); // очередь пуста
  });

  it('не звук — сразу ошибка без повторов', async () => {
    const id = await queued('uploads/bad', new TextEncoder().encode('<html>'));
    await processNext({ db, storage, now });
    expect(await asset(id)).toMatchObject({
      status: 'failed',
      processingError: 'not_audio',
      attempts: 1,
    });
  });

  it('временный сбой повторяется, после трёх попыток — ошибка', async () => {
    const id = await queued('uploads/flaky', new Uint8Array([1]));
    const normalize = async () => {
      throw new Error('ffmpeg exited /tmp/secret/path');
    };
    await processNext({ db, storage, now, normalize });
    expect(await asset(id)).toMatchObject({
      status: 'uploaded',
      attempts: 1,
      processingError: 'processing_failed',
    });
    // повтор не сразу: через минуту, потом через пять
    expect(await processNext({ db, storage, now, normalize })).toBe(false);
    clock = new Date(clock.getTime() + 61_000);
    expect(await processNext({ db, storage, now, normalize })).toBe(true);
    clock = new Date(clock.getTime() + 61_000);
    expect(await processNext({ db, storage, now, normalize })).toBe(false);
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect(await processNext({ db, storage, now, normalize })).toBe(true);
    expect(await asset(id)).toMatchObject({ status: 'failed', attempts: 3 });
    expect((await asset(id)).processingError).not.toContain('/tmp'); // без путей и вывода ffmpeg
  });

  it('упавший обработчик не держит файл: после истечения блокировки его берёт другой', async () => {
    const id = await queued('uploads/crash', new Uint8Array(readFileSync(makeMp3('crash.mp3'))));
    // первый обработчик взял файл и «упал» посреди работы
    const hang = new Promise<number>(() => {});
    void processNext({ db, storage, now, normalize: () => hang });
    await new Promise((r) => setTimeout(r, 300));
    expect((await asset(id)).status).toBe('processing');
    expect(await processNext({ db, storage, now })).toBe(false); // занят
    clock = new Date(clock.getTime() + 2 * 3600_000);
    expect(await processNext({ db, storage, now })).toBe(true);
    expect((await asset(id)).status).toBe('ready');
  });

  it('обработчик, у которого перехватили задачу, не затирает чужой результат', async () => {
    const id = await queued('uploads/slow', new Uint8Array(readFileSync(makeMp3('slow.mp3'))));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = processNext({
      db,
      storage,
      now,
      normalize: async () => {
        await gate;
        throw new Error('late failure');
      },
    });
    await new Promise((r) => setTimeout(r, 300));
    clock = new Date(clock.getTime() + 2 * 3600_000); // блокировка истекла
    expect(await processNext({ db, storage, now })).toBe(true);
    expect((await asset(id)).status).toBe('ready');
    release();
    await slow;
    expect(await asset(id)).toMatchObject({ status: 'ready', processingError: null });
  });

  it('файл заменили во время обработки — ни ошибки в журнале, ни лишней записи', async () => {
    for (const fails of [true, false]) {
      const id = await queued('uploads/replaced', new Uint8Array(1));
      const lines: string[] = [];
      await processNext({
        db,
        storage,
        now,
        log: (m) => lines.push(m),
        normalize: async (_input, output) => {
          await db.delete(schema.mediaAssets).where(eq(schema.mediaAssets.id, id));
          if (fails) throw new Error('gone');
          writeFileSync(output, 'x');
          return 1;
        },
      });
      expect(lines).toEqual([`media ${id}: no longer needed`]);
      expect(storage.objects.has(playbackKeyFor(id))).toBe(false);
    }
  });

  it('хранилище не отвечает: попытки не тратятся, файл дождётся и обработается', async () => {
    const id = await queued('uploads/outage', new Uint8Array(readFileSync(makeMp3('outage.mp3'))));
    const uploadedAt = (await asset(id)).updatedAt;
    const down = {
      ...storage,
      downloadToFile: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    };
    for (let i = 0; i < 6; i++) {
      expect(await processNext({ db, storage: down, now })).toBe(true);
      expect(await processNext({ db, storage: down, now })).toBe(false); // пауза
      clock = new Date(clock.getTime() + 3 * 60_000);
    }
    // сколько ждёт файл, видно по времени загрузки: по нему уходит письмо о сбое
    expect(await asset(id)).toMatchObject({
      status: 'uploaded',
      attempts: 0,
      updatedAt: uploadedAt,
    });
    expect(await processNext({ db, storage, now })).toBe(true);
    expect((await asset(id)).status).toBe('ready');
  });

  it('исходника в хранилище нет — это ошибка, а не вечный повтор', async () => {
    const id = await queued('uploads/gone', new Uint8Array([1]));
    const gone = {
      ...storage,
      downloadToFile: async () => {
        throw Object.assign(new Error('NoSuchKey'), { $metadata: { httpStatusCode: 404 } });
      },
    };
    for (let i = 0; i < 3; i++) {
      await processNext({ db, storage: gone, now });
      clock = new Date(clock.getTime() + 6 * 60_000);
    }
    expect((await asset(id)).status).toBe('failed');
  });

  it('остановка обрывает ffmpeg и возвращает файл в очередь без потери попытки', async () => {
    const id = await queued('uploads/stop', new Uint8Array(readFileSync(makeMp3('stop.mp3', 600))));
    const stopper = new AbortController();
    setTimeout(() => stopper.abort(), 700);
    const started = Date.now();
    expect(await processNext({ db, storage, now, signal: stopper.signal })).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await asset(id)).toMatchObject({ status: 'uploaded', attempts: 0, lockedUntil: null });
    await db.delete(schema.mediaAssets).where(eq(schema.mediaAssets.id, id));
  });

  it('после убитого обработчика временные папки убираются, чужие свежие остаются', async () => {
    const root = mkdtempSync(join(dir, 'tmp-'));
    const make = (name: string, hoursOld: number) => {
      const at = Date.now() / 1000 - hoursOld * 3600;
      mkdirSync(join(root, name));
      utimesSync(join(root, name), at, at);
    };
    make(`media-${process.pid}-AbCd12`, 0); // свой номер: прошлый запуск в том же контейнере
    make('media-999999-AbCd12', 1); // соседний обработчик работает
    make('media-AbCd12', 30); // брошенная прежней версией
    make('media-library', 30); // не наша
    expect(await cleanWorkDirs(root)).toBe(2);
    expect(readdirSync(root).sort()).toEqual(['media-999999-AbCd12', 'media-library']);
  });

  it('тишина без звука — не звук, без повторов', async () => {
    const path = join(dir, 'silence.mp3');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=d=0.05', path]);
    await expect(normalizeAudio(path, join(dir, 's.m4a'))).rejects.toBeInstanceOf(MediaRejected);
  });

  it('два обработчика одновременно не берут один и тот же файл', async () => {
    const a = await queued('uploads/p1', new Uint8Array([1]));
    const b = await queued('uploads/p2', new Uint8Array([2]));
    const seen: string[] = [];
    const normalize = async (input: string) => {
      seen.push(readFileSync(input)[0]!.toString());
      await new Promise((r) => setTimeout(r, 200));
      throw new MediaRejected('not_audio');
    };
    await Promise.all([
      processNext({ db, storage, now, normalize }),
      processNext({ db, storage, now, normalize }),
    ]);
    expect(seen.sort()).toEqual(['1', '2']);
    expect((await asset(a)).attempts).toBe(1);
    expect((await asset(b)).attempts).toBe(1);
  });
});
