import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@it/db';
import { backupFrom, nextBackupAt, runBackup } from '../server/backup';
import { beat, FILES_FAILED, serviceHealth } from '../server/service-status';

/**
 * Резервная копия: pnpm backup:worker — каждую ночь в 3:00 по Москве;
 * pnpm backup:now — сделать сейчас и выйти. Куда — BACKUP_DIR или BACKUP_S3_*
 * (docs/operations.md). Нужны pg_dump и pg_restore той же версии, что база.
 */
const RETRY_MS = 30 * 60_000;

async function main(): Promise<number> {
  const env = process.env;
  const url = env.DATABASE_URL;
  if (!url) {
    console.error('В .env не задан DATABASE_URL');
    return 1;
  }
  const config = backupFrom(env);
  if (typeof config === 'string') {
    console.error(config);
    return 1;
  }
  const { target, storage } = config;
  const db = createDb(url, { max: 1 });
  const log = (message: string) => console.warn(`${new Date().toISOString()} ${message}`);

  const once = async (): Promise<boolean> => {
    try {
      const r = await runBackup({ databaseUrl: url, target, storage });
      // база скопирована, но часть файлов хранилище не отдало: об этом — отдельное письмо
      await beat(db, 'backup', {
        ok: true,
        ...(r.failedFiles > 0 ? { error: FILES_FAILED } : {}),
      });
      log(
        `копия готова и проверена: ${r.key}, ${Math.ceil(r.bytes / 1024)} КБ, новых файлов: ${r.newFiles}${r.failedFiles > 0 ? `, НЕ скопировано файлов: ${r.failedFiles}` : ''}`,
      );
      return true;
    } catch (error) {
      log(`копия не удалась: ${(error as Error).message.slice(0, 300)}`);
      await beat(db, 'backup', { ok: false, error: 'backup_failed' }).catch(() => undefined);
      return false;
    }
  };

  if (process.argv.includes('--now')) {
    const ok = await once();
    await db.$client.end();
    return ok ? 0 : 1;
  }
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => (stopping = true));
  log('служба резервных копий запущена');
  let retryAt = 0;
  while (!stopping) {
    const now = new Date();
    try {
      const last = (await serviceHealth(db, now)).find((s) => s.name === 'backup')?.lastOkAt;
      if (now.getTime() >= retryAt && nextBackupAt(last ?? null, now) <= now) {
        if (!(await once())) retryAt = Date.now() + RETRY_MS;
      }
    } catch (error) {
      log(`ошибка цикла: ${(error as Error).name}`);
    }
    for (let i = 0; i < 60 && !stopping; i++) await sleep(1000);
  }
  await db.$client.end();
  return 0;
}

main().then((code) => process.exit(code));
