import { createInterface } from 'node:readline';
import { createDb } from '@it/db';
import { fetchCover, loadCover, missingCovers } from '../server/cover-pack';
import { createS3Storage, s3ConfigFrom } from '../server/storage';

/**
 * Обложки роликов для сервера, с которого YouTube не открывается (ADR 0024):
 *   covers list  > list.txt                — на сервере: каких обложек нет;
 *   covers fetch < list.txt > covers.txt   — там, где YouTube открывается;
 *   covers load  < covers.txt              — на сервере: положить в хранилище.
 * Повторять можно сколько угодно. Данные идут в stdout, сообщения — в stderr.
 */
const PARALLEL = 6;

/** Выполнить work для каждой строки stdin, не больше PARALLEL сразу. */
async function eachLine(work: (line: string) => Promise<boolean>): Promise<number> {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let ok = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = await lines.next(); !next.done; next = await lines.next()) {
        if (!next.value.startsWith('{')) continue; // пустая строка или заголовок команды от pnpm
        if (await work(next.value)) ok += 1;
        else failed += 1;
      }
    }),
  );
  console.error(`готово: ${ok}, не получилось: ${failed}`);
  return failed > 0 || ok === 0 ? 1 : 0;
}

function siteStorage() {
  const config = s3ConfigFrom(process.env, 'S3_');
  if (!config) throw new Error('не заданы S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY');
  return createS3Storage(config);
}

async function list(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('не задан DATABASE_URL');
  const db = createDb(url, { max: 1 });
  try {
    const missing = await missingCovers(db, siteStorage());
    for (const ref of missing) process.stdout.write(`${JSON.stringify(ref)}\n`);
    console.error(`нет обложек: ${missing.length}`);
    return 0;
  } finally {
    await db.$client.end();
  }
}

async function main(): Promise<number> {
  switch (process.argv[2]) {
    case 'list':
      return list();
    case 'fetch':
      return eachLine(async (line) => {
        const out = await fetchCover(line, fetch);
        if (out) process.stdout.write(`${out}\n`);
        else console.error(`не скачалась: ${line.slice(0, 200)}`);
        return out !== null;
      });
    case 'load': {
      const storage = siteStorage();
      return eachLine((line) => loadCover(line, storage));
    }
    default:
      console.error('Команды: list, fetch, load (подробно — docs/operations.md)');
      return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: Error) => {
    console.error(`Не получилось: ${error.message.slice(0, 300)}`);
    process.exitCode = 1;
  },
);
