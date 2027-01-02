import { json } from '@/server/http';
import { databaseAnswers, serviceHealth } from '@/server/service-status';
import { db, storage } from '@/server/services';

/**
 * Готов ли сайт к работе: база, хранилище файлов, фоновые службы. Для внешнего
 * мониторинга (Uptime Kuma): 200 — всё в порядке, 503 — что-то сломано, и в
 * ответе видно что. /api/health рядом отвечает только «процесс жив» — по нему
 * Docker решает, перезапускать ли сайт, и сбой базы перезапуском не лечится.
 */
export const dynamic = 'force-dynamic';

async function storageAnswers(): Promise<boolean> {
  const s = storage();
  if (!s) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    // несуществующий ключ: живое хранилище отвечает «нет такого», а не ошибкой
    await Promise.race([
      s.head('health/ping'),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 3000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(): Promise<Response> {
  const [database, files] = await Promise.all([databaseAnswers(db()), storageAnswers()]);
  const services = database ? await serviceHealth(db()).catch(() => []) : [];
  const ok = database && files && services.every((s) => s.state === 'ok');
  return json(
    {
      status: ok ? 'ok' : 'error',
      checks: {
        database: database ? 'ok' : 'down',
        storage: files ? 'ok' : 'down',
        ...Object.fromEntries(services.map((s) => [s.name, s.state])),
      },
      time: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 },
  );
}
