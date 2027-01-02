import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backupFrom,
  DB_PREFIX,
  isEmptyDatabase,
  restoreDump,
  restoreFiles,
} from '../server/backup';

/**
 * Восстановление из резервной копии: pnpm backup:restore [имя копии]
 * Только в пустую базу из DATABASE_URL: рабочую базу команда не затирает.
 * Файлы, которых нет в хранилище S3_*, возвращаются туда же. Если вернулись не
 * все: pnpm backup:restore --files — только файлы, базу эта команда не трогает.
 */
async function files(config: Exclude<ReturnType<typeof backupFrom>, string>): Promise<number> {
  if (!config.storage) {
    console.warn('хранилище S3_* не задано: файлы не возвращались');
    return 0;
  }
  const again = 'повторите: pnpm backup:restore --files';
  try {
    const { restored, failed } = await restoreFiles(config.target, config.storage);
    console.warn(`возвращено файлов: ${restored}`);
    if (failed === 0) return 0;
    console.error(`не вернулось файлов: ${failed}; ${again}`);
  } catch (error) {
    console.error(`файлы не вернулись: ${(error as Error).message.slice(0, 200)}; ${again}`);
  }
  return 1;
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('В .env не задан DATABASE_URL');
    return 1;
  }
  const config = backupFrom(process.env);
  if (typeof config === 'string') {
    console.error(config);
    return 1;
  }
  const args = process.argv.slice(2).filter((a) => a !== '--');
  if (args.includes('--files')) return files(config);
  const { target } = config;
  const wanted = args[0];
  const copies = [...(await target.list(DB_PREFIX)).keys()].sort();
  const key = wanted ? copies.find((k) => k.includes(wanted)) : copies.at(-1);
  if (!key) {
    console.error(`Копия не найдена. Есть: ${copies.join(', ') || 'ни одной'}`);
    return 1;
  }
  if (!(await isEmptyDatabase(url))) {
    console.error(
      'База из DATABASE_URL не пустая. Создайте новую пустую базу и укажите её. ' +
        'Если база уже восстановлена, а файлы нет: pnpm backup:restore --files',
    );
    return 1;
  }
  const dir = await mkdtemp(join(tmpdir(), 'restore-'));
  try {
    const path = join(dir, 'db.dump');
    await target.fetch(key, path);
    console.warn(`база восстановлена из ${key}: ${await restoreDump(url, path)}`);
    return await files(config);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(`Не получилось: ${error.message.slice(0, 300)}`);
    process.exit(1);
  },
);
