import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { ObjectStorage } from './storage';

const { mediaAssets, contentItems } = schema;

/**
 * Обработка загруженного аудио: проверка, что это действительно звук,
 * выравнивание громкости (EBU R128, двухпроходный loudnorm) и перекодирование
 * в AAC 64 кбит/с моно — около 29 МБ на час, нормально и на мобильном интернете.
 *
 * Почему один файл .m4a, а не HLS: у аудио одно качество, переключать нечего.
 * Файл с faststart перематывается через Range-запросы в любом браузере без
 * сторонних скриптов и сразу годится для «Скачать» (см. docs/adr/0008).
 */

const MAX_ATTEMPTS = 3;
/** Пауза после 1-й и 2-й неудачной попытки обработки: сбой часто проходит сам. */
const RETRY_MS = [60_000, 5 * 60_000];
/** Хранилище не ответило: файл ни при чём, попытка не тратится, пробуем позже. */
const STORAGE_RETRY_MS = 2 * 60_000;
/** Блокировка задачи; пока обработчик жив, он продлевает её каждые HEARTBEAT_MS. */
const LOCK_MS = 15 * 60_000;
const HEARTBEAT_MS = 5 * 60_000;
const MAX_DURATION_SEC = 8 * 3600;
const TARGET = 'I=-16:TP=-1.5:LRA=11';
/** Форматы звука, которые принимаем. Остальные (плейлисты HLS, ffconcat и т. п.) ffmpeg не откроет. */
const AUDIO_FORMATS =
  'mp3,mov,mp4,m4a,3gp,3g2,mj2,ogg,wav,w64,flac,aac,matroska,webm,amr,asf,aiff,caf';
/**
 * Загруженный файл — чужие данные. Только локальный файл и только звуковые
 * форматы: «плейлист» внутри загрузки не заставит ffmpeg ходить по сети или
 * читать другие файлы сервера.
 */
const SAFE_INPUT = [
  '-hide_banner',
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  AUDIO_FORMATS,
];

/** Ошибки, после которых тот же файл стоит обработать ещё раз (кнопка в кабинете). */
export const RETRYABLE = ['processing_failed', 'worker_crashed'] as const;

/** Ошибка, которую повтор не исправит (файл не звук, слишком длинный). */
export class MediaRejected extends Error {}
/** Сбой связи с хранилищем: с самим файлом всё в порядке. */
class StorageTrouble extends Error {}
/** Обработчик останавливают (обновление сайта): файл возвращается в очередь. */
class Stopped extends Error {}

/** Ответ «такого файла нет» — не сбой связи: повторять бесконечно нечего. */
const isGone = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;

async function viaStorage<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (isGone(error)) throw error;
    throw new StorageTrouble('storage_unavailable', { cause: error });
  }
}

/** Дождаться работы или сигнала остановки — что раньше. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Stopped('stopped'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function run(
  cmd: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 1_000_000) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-200_000); // хвоста достаточно
    });
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(kill, timeoutMs);
    if (signal?.aborted) kill();
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => {
      signal?.removeEventListener('abort', kill);
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code, killedBy) => {
      signal?.removeEventListener('abort', kill);
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(new Error(`${cmd} exited with ${killedBy ?? code}`, { cause: stderr.slice(-2000) }));
    });
  });
}

export async function probe(path: string): Promise<{ durationSec: number; hasAudio: boolean }> {
  let out: string;
  try {
    ({ stdout: out } = await run(
      'ffprobe',
      [
        ...SAFE_INPUT,
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        path,
      ],
      60_000,
    ));
  } catch {
    throw new MediaRejected('not_audio');
  }
  const info = JSON.parse(out) as {
    streams?: Array<{ codec_type?: string }>;
    format?: { duration?: string };
  };
  return {
    hasAudio: (info.streams ?? []).some((s) => s.codec_type === 'audio'),
    durationSec: Number(info.format?.duration ?? 0),
  };
}

/** Двухпроходное выравнивание громкости и перекодирование в .m4a (AAC, моно). */
export async function normalizeAudio(
  input: string,
  output: string,
  signal?: AbortSignal,
): Promise<number> {
  const meta = await probe(input);
  if (!meta.hasAudio) throw new MediaRejected('not_audio');
  if (!(meta.durationSec > 0)) throw new MediaRejected('not_audio');
  if (meta.durationSec > MAX_DURATION_SEC) throw new MediaRejected('too_long');
  // час звука обрабатывается примерно за минуту; ограничение — длительность самой записи
  const timeoutMs = Math.max(5 * 60_000, meta.durationSec * 1000);

  const { stderr } = await run(
    'ffmpeg',
    [
      '-nostdin',
      ...SAFE_INPUT,
      '-i',
      input,
      '-vn',
      '-af',
      `loudnorm=${TARGET}:print_format=json`,
      '-f',
      'null',
      '-',
    ],
    timeoutMs,
    signal,
  );
  let m: Record<string, string>;
  try {
    m = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  } catch {
    throw new MediaRejected('not_audio'); // ffmpeg не смог измерить громкость: это не звук
  }
  const measured = [
    `measured_I=${m.input_i}`,
    `measured_TP=${m.input_tp}`,
    `measured_LRA=${m.input_lra}`,
    `measured_thresh=${m.input_thresh}`,
    `offset=${m.target_offset}`,
  ];
  // тишина даёт -inf: такую запись выравнивать нечего, это не урок
  if (
    [m.input_i, m.input_tp, m.input_lra, m.input_thresh, m.target_offset].some(
      (v) => !Number.isFinite(Number(v)),
    )
  ) {
    throw new MediaRejected('not_audio');
  }

  await run(
    'ffmpeg',
    [
      '-nostdin',
      ...SAFE_INPUT,
      '-y',
      '-i',
      input,
      '-vn',
      '-sn',
      '-dn',
      // убираем метаданные: в записях с телефона бывают место и модель устройства
      '-map_metadata',
      '-1',
      '-af',
      `loudnorm=${TARGET}:${measured.join(':')}:linear=true,aresample=44100`,
      '-ac',
      '1',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      '+faststart',
      output,
    ],
    timeoutMs,
    signal,
  );
  const result = await probe(output);
  return Math.round(result.durationSec);
}

/**
 * Папки, оставшиеся от обработчика, которого убили посреди работы: в каждой до
 * двух копий лекции. Зовётся при запуске: папка со своим номером процесса —
 * точно чужая старая, остальные — если им больше суток.
 */
const workDir = `media-${process.pid}-`;
export async function cleanWorkDirs(root = tmpdir(), now = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await readdir(root)) {
    if (!/^media-(\d+-)?\w{6}$/.test(name)) continue;
    const path = join(root, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isDirectory()) continue;
    if (!name.startsWith(workDir) && now - info.mtimeMs < 24 * 3600_000) continue;
    await rm(path, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/** Ключ готового файла в хранилище. */
export const playbackKeyFor = (assetId: string) => `media/${assetId}/listen.m4a`;

/**
 * Взять из очереди один файл и обработать. true — был файл (даже если не вышло).
 * Несколько обработчиков не возьмут один файл (SKIP LOCKED); упавший обработчик
 * не держит файл вечно: блокировка истекает, и файл берёт другой. signal —
 * остановка: ffmpeg прерывается, файл сразу возвращается в очередь.
 */
export async function processNext(deps: {
  db: Database;
  storage: ObjectStorage;
  now?: () => Date;
  normalize?: typeof normalizeAudio;
  signal?: AbortSignal;
  log?: (message: string) => void;
}): Promise<boolean> {
  const { db, storage, signal } = deps;
  const now = deps.now ?? (() => new Date());
  const normalize = deps.normalize ?? normalizeAudio;
  const log = deps.log ?? (() => {});
  const at = now();

  // Исчерпавшие попытки после падения обработчика — в «ошибку», чтобы не висели.
  await db
    .update(mediaAssets)
    .set({ status: 'failed', processingError: 'worker_crashed', lockedUntil: null, updatedAt: at })
    .where(
      sql`${mediaAssets.status} = 'processing' AND ${mediaAssets.lockedUntil} < ${at} AND ${mediaAssets.attempts} >= ${MAX_ATTEMPTS}`,
    );

  const [job] = await db
    .update(mediaAssets)
    .set({
      status: 'processing',
      attempts: sql`${mediaAssets.attempts} + 1`,
      lockedUntil: new Date(at.getTime() + LOCK_MS),
      // сколько файл ждёт, считаем от загрузки, а не от последней попытки
      updatedAt: sql`${mediaAssets.updatedAt}`,
    })
    .where(
      sql`${mediaAssets.id} = (
        SELECT id FROM ${mediaAssets}
        WHERE kind = 'audio' AND attempts < ${MAX_ATTEMPTS}
          AND ((status = 'uploaded' AND locked_until IS NULL) OR locked_until < ${at})
          AND status IN ('uploaded', 'processing')
        ORDER BY created_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )`,
    )
    .returning();
  if (!job) return false;

  // Обновлять только «свою» задачу: если блокировку перехватили, наш результат не нужен.
  const mine = sql`${mediaAssets.id} = ${job.id} AND ${mediaAssets.status} = 'processing' AND ${mediaAssets.attempts} = ${job.attempts}`;
  const heartbeat = setInterval(() => {
    void db
      .update(mediaAssets)
      .set({
        lockedUntil: new Date(now().getTime() + LOCK_MS),
        updatedAt: sql`${mediaAssets.updatedAt}`,
      })
      .where(mine)
      .catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const dir = await mkdtemp(join(tmpdir(), workDir));
  try {
    const input = join(dir, 'source');
    const output = join(dir, 'listen.m4a');
    await untilStopped(viaStorage(storage.downloadToFile(job.storageKey, input)), signal);
    const durationSec = await untilStopped(normalize(input, output, signal), signal);
    const playbackKey = playbackKeyFor(job.id);
    await untilStopped(viaStorage(storage.uploadFile(playbackKey, output, 'audio/mp4')), signal);
    const playbackBytes = (await stat(output)).size;
    const won = await db.transaction(async (tx) => {
      const updated = await tx
        .update(mediaAssets)
        .set({
          status: 'ready',
          playbackKey,
          playbackBytes,
          durationSec,
          lockedUntil: null,
          processingError: null,
          updatedAt: now(),
        })
        .where(mine)
        .returning({ id: mediaAssets.id });
      if (updated.length === 0) return false;
      await tx
        .update(contentItems)
        .set({ durationSec })
        .where(eq(contentItems.mediaAssetId, job.id));
      return true;
    });
    if (won) log(`media ${job.id}: ready, ${durationSec}s`);
    else {
      // файл заменили или удалили — готовая запись никому не нужна; если его доделал
      // другой обработчик, запись его, и трогать её нельзя
      const left = await db.$count(mediaAssets, eq(mediaAssets.id, job.id));
      if (left === 0) await storage.delete(playbackKey);
      log(`media ${job.id}: ${left === 0 ? 'no longer needed' : 'taken over by another worker'}`);
    }
  } catch (error) {
    if (error instanceof Stopped || error instanceof StorageTrouble) {
      const stopped = error instanceof Stopped;
      await db
        .update(mediaAssets)
        .set({
          status: 'uploaded',
          attempts: sql`${mediaAssets.attempts} - 1`,
          lockedUntil: stopped ? null : new Date(now().getTime() + STORAGE_RETRY_MS),
          updatedAt: sql`${mediaAssets.updatedAt}`,
        })
        .where(mine);
      log(`media ${job.id}: ${error.message}, back in the queue`);
      return true;
    }
    const rejected = error instanceof MediaRejected;
    const final = rejected || job.attempts >= MAX_ATTEMPTS;
    // В БД и журнал — только код ошибки, без путей и вывода ffmpeg.
    const code = rejected ? error.message : 'processing_failed';
    const own = await db
      .update(mediaAssets)
      .set({
        status: final ? 'failed' : 'uploaded',
        processingError: code,
        lockedUntil: final
          ? null
          : new Date(now().getTime() + (RETRY_MS[job.attempts - 1] ?? RETRY_MS.at(-1)!)),
        updatedAt: final ? now() : sql`${mediaAssets.updatedAt}`,
      })
      .where(mine)
      .returning({ id: mediaAssets.id });
    // файл заменили или удалили, пока он обрабатывался: это не сбой
    if (own.length === 0) log(`media ${job.id}: no longer needed`);
    else log(`media ${job.id}: ${code}${final ? '' : ', will retry'}`);
  } finally {
    clearInterval(heartbeat);
    await rm(dir, { recursive: true, force: true });
  }
  return true;
}
