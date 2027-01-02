import { and, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import { pickText } from '@it/shared';
import type { Mailer } from './mail/mailer';
import { RETRYABLE } from './media-processing';
import { backupIncomplete, mediaQueueMinutes, serviceHealth, updateFailed } from './service-status';

const { alerts, authIdentities, contentItems, importRules, mediaAssets, siteSettings, users } =
  schema;

/**
 * О сбое преподаватель узнаёт из письма, а не от слушателей. Проверку делают
 * оба обработчика (аудио и импорт): если встал один, о нём напишет другой.
 * О полном отключении сервера письмо отправить некому — для этого нужен
 * внешний мониторинг адреса /api/health/ready (docs/operations.md).
 */
export type Problem =
  | 'media_down'
  | 'import_down'
  | 'backup_late'
  | 'backup_files'
  | 'notify_down'
  | 'youtube'
  | 'queue'
  | 'media_failed'
  | 'update_failed';

/** Сбой должен продержаться: перезапуск сервера или разовая ошибка YouTube — не повод писать. */
const HOLD_MS = 15 * 60_000;
const QUEUE_MINUTES = 60;
const YOUTUBE_HOURS = 6;

const TEXT: Record<Problem, string> = {
  media_down: 'Не работает обработка аудио: новые аудиоуроки не станут готовы к публикации.',
  import_down:
    'Не работает автоматическое добавление: новые ролики с YouTube не появятся на сайте.',
  backup_late: 'Больше суток нет новой резервной копии сайта.',
  backup_files:
    'Резервная копия базы готова, но не все файлы (аудио, материалы, обложки) в неё попали: хранилище их не отдало. Тот, кто обслуживает сайт, увидит их в журнале службы копий.',
  notify_down:
    'Не уходят уведомления: авторы вопросов не узнают об ответах, подписчики — о новостях и новых уроках.',
  youtube:
    'YouTube не отвечает на запросы сайта уже несколько часов. Проверьте ключ: «Настройки» → «YouTube».',
  queue: 'Аудиофайл ждёт обработки больше часа.',
  media_failed:
    'Аудиофайл не удалось обработать. Откройте урок в кабинете и нажмите «Обработать ещё раз».',
  update_failed:
    'Сайт не смог обновиться и работает на прежней версии. Откройте «Настройки» → «Обновления».',
};

export async function findProblems(db: Database, now: Date): Promise<Problem[]> {
  const out: Problem[] = [];
  const health = await serviceHealth(db, now);
  const state = (name: string) => health.find((h) => h.name === name)?.state;
  const bad = (name: string) => state(name) === 'stale' || state(name) === 'failed';
  if (bad('media')) out.push('media_down');
  if (bad('import')) out.push('import_down');
  if (bad('backup')) out.push('backup_late');
  if (backupIncomplete(health)) out.push('backup_files');
  if (bad('notify')) out.push('notify_down');
  if (!out.includes('media_down') && (await mediaQueueMinutes(db, now)) > QUEUE_MINUTES) {
    out.push('queue');
  }
  const since = new Date(now.getTime() - YOUTUBE_HOURS * 3_600_000);
  const failing = await db.$count(
    importRules,
    and(
      eq(importRules.enabled, true),
      isNotNull(importRules.lastError),
      or(isNull(importRules.lastSuccessAt), lt(importRules.lastSuccessAt, since)),
      lt(importRules.createdAt, since),
    ),
  );
  if (failing > 0) out.push('youtube');
  // файл, который не звук, человек видит сразу; здесь — сбой обработки, о нём никто не узнает
  const [broken] = await db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .innerJoin(contentItems, eq(contentItems.mediaAssetId, mediaAssets.id))
    .where(
      and(
        eq(mediaAssets.status, 'failed'),
        inArray(mediaAssets.processingError, [...RETRYABLE]),
        isNull(contentItems.deletedAt),
      ),
    )
    .limit(1);
  if (broken) out.push('media_failed');
  if (await updateFailed(db)) out.push('update_failed');
  return out;
}

async function recipients(db: Database): Promise<string[]> {
  const rows = await db
    .select({ email: authIdentities.email })
    .from(authIdentities)
    .innerJoin(users, eq(users.id, authIdentities.userId))
    .where(
      and(
        inArray(users.role, ['teacher', 'admin']),
        eq(users.status, 'active'),
        isNull(users.deletedAt),
        eq(authIdentities.provider, 'email'),
        isNotNull(authIdentities.emailVerifiedAt),
      ),
    );
  return rows.flatMap((r) => (r.email ? [r.email] : []));
}

/** Один проход: новые сбои — в письмо, прошедшие — забыть. Возвращает, о чём написали. */
export async function checkAndAlert(deps: {
  db: Database;
  mailer: Mailer;
  appUrl: string;
  now?: () => Date;
}): Promise<Problem[]> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const problems = await findProblems(db, now);
  await db.delete(alerts).where(problems.length > 0 ? notInArray(alerts.key, problems) : sql`true`);
  if (problems.length === 0) return [];
  await db
    .insert(alerts)
    .values(problems.map((key) => ({ key, openedAt: now })))
    .onConflictDoNothing();
  // «забрать» сбой может только один обработчик: второго письма не будет
  const due = await db
    .update(alerts)
    .set({ mailedAt: now })
    .where(
      and(
        inArray(alerts.key, problems),
        isNull(alerts.mailedAt),
        lt(alerts.openedAt, new Date(now.getTime() - HOLD_MS + 1)),
      ),
    )
    .returning({ key: alerts.key });
  const keys = due.map((d) => d.key as Problem);
  if (keys.length === 0) return [];
  const to = await recipients(db);
  const site = parseSiteSettings(await db.select().from(siteSettings));
  const main = site['site.locales'].default;
  const name = pickText(site['site.name'], main, main);
  const text = [
    'На сайте сбой, который стоит проверить:',
    ...keys.map((k) => `— ${TEXT[k]}`),
    `Кабинет: ${deps.appUrl}/studio`,
    'Если сайт обслуживает кто-то другой, перешлите ему это письмо. Уроки, которые уже опубликованы, слушателям доступны.',
    `— «${name}»`,
  ].join('\n\n');
  const sent = await Promise.allSettled(
    to.map((email) => deps.mailer.send({ to: email, subject: `Сбой на сайте «${name}»`, text })),
  );
  if (sent.every((s) => s.status === 'rejected')) {
    // почта не ушла или писать пока некому — попробуем в следующий раз
    await db
      .update(alerts)
      .set({ mailedAt: null })
      .where(and(inArray(alerts.key, keys), gt(alerts.openedAt, new Date(0))));
    return [];
  }
  return keys;
}

/** Проверка раз в 5 минут внутри обработчика; без почты и адреса сайта — не делается. */
export function startAlerts(
  deps: { db: Database; mailer: Mailer | null; appUrl: string | undefined },
  log: (message: string) => void,
): () => void {
  const { db, mailer, appUrl } = deps;
  if (!mailer || !appUrl) {
    log('письма о сбоях выключены: в .env нет SMTP_*, MAIL_FROM или APP_URL');
    return () => undefined;
  }
  const timer = setInterval(() => {
    checkAndAlert({ db, mailer, appUrl })
      .then((sent) => {
        if (sent.length > 0) log(`письмо о сбое: ${sent.join(', ')}`);
      })
      .catch((error: Error) => log(`проверка сбоев не удалась: ${error.name}`));
  }, 5 * 60_000);
  return () => clearInterval(timer);
}
