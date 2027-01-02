import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupFrom } from '../server/backup';
import { s3ConfigFrom } from '../server/storage';

/**
 * Часть deploy/backup-storage.sh: годится ли хранилище для копий. Пишет маленький
 * файл, читает его обратно, видит в списке и удаляет. Ключи приходят в BACKUP_S3_*.
 */
async function main(): Promise<number> {
  const config = s3ConfigFrom(process.env, 'BACKUP_S3_')
    ? backupFrom(process.env)
    : 'Заполнены не все данные хранилища';
  if (typeof config === 'string') {
    console.error(config);
    return 1;
  }
  const { target } = config;
  const dir = await mkdtemp(join(tmpdir(), 'backup-check-'));
  const key = `unchecked/check-${randomUUID()}`;
  const path = join(dir, 'a');
  let step = 'записать файл';
  try {
    await writeFile(path, key);
    await target.put(key, path);
    step = 'прочитать файл';
    await target.fetch(key, join(dir, 'b'));
    if ((await readFile(join(dir, 'b'), 'utf8')) !== key) throw new Error('другое содержимое');
    step = 'получить список файлов';
    if (!(await target.list(key)).has(key)) throw new Error('файла нет в списке');
    step = 'удалить файл';
    await target.remove(key);
    console.warn('Хранилище работает: запись, чтение, список и удаление.');
    return 0;
  } catch (error) {
    const e = error as Error & { cause?: { code?: string } };
    console.error(
      `Не получилось ${step}: ${e.name} ${e.cause?.code ?? ''} ${e.message}`.slice(0, 300),
    );
    return 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

process.exit(await main());
