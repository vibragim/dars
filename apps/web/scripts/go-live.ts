import { createDb } from '@it/db';
import { removeDemoAccess } from '../server/go-live';

/** Часть deploy/go-live.sh: убрать из базы входы и послабления показа. Отдельно не запускать. */
async function main(): Promise<number> {
  const { DATABASE_URL, AUTH_SECRET } = process.env;
  const domain = process.env.DEMO_LOGIN_DOMAIN || 'demo';
  if (!DATABASE_URL || !AUTH_SECRET) {
    console.error('Нужны DATABASE_URL и AUTH_SECRET');
    return 1;
  }
  const db = createDb(DATABASE_URL, { max: 1 });
  try {
    const r = await removeDemoAccess({ db, secret: AUTH_SECRET, domain });
    console.warn(
      `Код из приложения для команды: ${r.mfaRestored ? 'снова нужен' : 'и так был нужен'}. ` +
        `Временных входов убрано: ${r.teachers + r.listeners}.`,
    );
    return 0;
  } finally {
    await db.$client.end();
  }
}

process.exitCode = await main();
