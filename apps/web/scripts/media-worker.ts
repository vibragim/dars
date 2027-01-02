import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@it/db';
import { startAlerts } from '../server/alerts';
import { mailerFrom } from '../server/mail/mailer';
import { createMediaUploads } from '../server/media';
import { cleanWorkDirs, processNext } from '../server/media-processing';
import { createTrash } from '../server/trash';
import { createS3Storage } from '../server/storage';
import { startHeartbeat } from '../server/service-status';

/**
 * Обработчик загруженных файлов: pnpm media:worker
 * Берёт файлы из очереди по одному; несколько обработчиков можно запускать
 * параллельно. Раз в час убирает брошенные загрузки.
 */
const REQUIRED = [
  'DATABASE_URL',
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
] as const;

async function main(): Promise<number> {
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(`В .env не заданы: ${missing.join(', ')}`);
    return 1;
  }
  const env = process.env as unknown as Record<(typeof REQUIRED)[number], string>;
  const db = createDb(env.DATABASE_URL, { max: 2 });
  const storage = createS3Storage({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  });
  const uploads = createMediaUploads({ db, storage });
  // журнал обработчика: id файла и коды ошибок, без личных данных
  const log = (message: string) => console.warn(`${new Date().toISOString()} ${message}`);

  // остановка (обновление сайта) прерывает ffmpeg: файл сразу вернётся в очередь
  const stopper = new AbortController();
  const { signal } = stopper;
  const stop = () => {
    if (!signal.aborted) log('остановка: текущий файл возвращается в очередь');
    stopper.abort();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  log('обработчик запущен');
  const left = await cleanWorkDirs().catch(() => 0);
  if (left > 0) log(`убрано временных папок: ${left}`);
  let nextCleanup = 0;
  const pause = (ms: number) => sleep(ms, undefined, { signal }).catch(() => undefined);
  // отметка «я жив» идёт отдельно от работы: длинная лекция обрабатывается дольше срока
  let state: { ok: boolean; error?: string } = { ok: true };
  const stopBeat = startHeartbeat(db, 'media', () => state);
  const stopAlerts = startAlerts(
    { db, mailer: mailerFrom(process.env), appUrl: process.env.APP_URL },
    log,
  );
  while (!signal.aborted) {
    try {
      if (Date.now() >= nextCleanup) {
        const removed = await uploads.cleanupStale();
        if (removed > 0) log(`убрано брошенных загрузок: ${removed}`);
        const purged = await createTrash(db, storage).purge();
        if (purged > 0) log(`из корзины удалено насовсем: ${purged}`);
        nextCleanup = Date.now() + 3600_000;
      }
      const worked = await processNext({ db, storage, log, signal });
      state = { ok: true };
      if (!worked) await pause(5000);
    } catch (error) {
      // БД или хранилище недоступны — подождать и попробовать снова
      state = { ok: false, error: (error as Error).name };
      log(`ошибка цикла: ${(error as Error).name}`);
      await pause(15_000);
    }
  }
  stopBeat();
  stopAlerts();
  await db.$client.end();
  return 0;
}

main().then((code) => process.exit(code));
