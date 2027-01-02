import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@it/db';
import { startAlerts } from '../server/alerts';
import { mailerFrom } from '../server/mail/mailer';
import { fetchPlaylist } from '../server/youtube';
import { createYoutubeKey } from '../server/youtube-key';
import { createYoutubeSync } from '../server/youtube-sync';
import { startHeartbeat } from '../server/service-status';

/**
 * Обработчик автосинхронизации: pnpm import:worker
 * Раз в минуту смотрит, каким правилам пора (каждое правило — раз в 15 минут),
 * и добавляет новые ролики из плейлистов YouTube. Несколько обработчиков можно
 * запускать параллельно: одно правило возьмёт только один.
 */
async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('В .env не задан DATABASE_URL');
    return 1;
  }
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    console.error('В .env не задан AUTH_SECRET');
    return 1;
  }
  const db = createDb(url, { max: 2 });
  // ключ читается перед каждым запросом: лектор мог вставить его в кабинете только что
  const youtubeKey = createYoutubeKey({
    db,
    secret,
    envKey: process.env.YOUTUBE_API_KEY,
    fetch,
  });
  const sync = createYoutubeSync({
    db,
    fetchPlaylist: async (id, opts) =>
      fetchPlaylist(id, { fetch, apiKey: await youtubeKey.get(), ...opts }),
  });
  // журнал: только счётчики и имена ошибок, без личных данных
  const log = (message: string) => console.warn(`${new Date().toISOString()} ${message}`);

  let stopping = false;
  const stop = () => {
    stopping = true;
    log('остановка после текущего прохода');
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  // база может подняться позже обработчика: из-за строки в журнале не падаем
  const mode = await youtubeKey.get().then(
    (k) => (k ? 'YouTube Data API' : 'RSS без ключа API'),
    () => 'база пока недоступна',
  );
  log(`обработчик импорта запущен (${mode})`);
  // отметка «я жив» идёт отдельно от работы: длинная лекция обрабатывается дольше срока
  let state: { ok: boolean; error?: string } = { ok: true };
  const stopBeat = startHeartbeat(db, 'import', () => state);
  const stopAlerts = startAlerts(
    { db, mailer: mailerFrom(process.env), appUrl: process.env.APP_URL },
    log,
  );
  while (!stopping) {
    try {
      const { rules, added } = await sync.runDue();
      state = { ok: true };
      if (rules > 0) log(`проверено правил: ${rules}, добавлено уроков: ${added}`);
    } catch (error) {
      state = { ok: false, error: (error as Error).name };
      log(`ошибка прохода: ${(error as Error).name}`);
    }
    for (let i = 0; i < 60 && !stopping; i++) await sleep(1000);
  }
  stopBeat();
  stopAlerts();
  await db.$client.end();
  return 0;
}

main().then((code) => process.exit(code));
