import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@it/db';
import { mailerFrom } from '../server/mail/mailer';
import {
  createNotifyDispatcher,
  DispatchFailure,
  type DispatchRun,
} from '../server/notify-dispatch';
import { authorPrivateKey, authorPublicKeyOf } from '../server/question-crypto';
import {
  createQuestionNotifier,
  NotifyFailure,
  type NotifyHealth,
  type NotifyRun,
} from '../server/question-notify';
import { beat, startHeartbeat } from '../server/service-status';
import { vapidKeys, type VapidKeys } from '../server/web-push';

/**
 * Обработчик уведомлений: pnpm notify:worker
 * Отправляет авторам вопросов письмо «на ваш вопрос ответили» (ADR 0018) —
 * пачкой раз в день. Только у него есть QUESTION_AUTHOR_PRIVATE_KEY: сайт связь
 * «вопрос → автор» открыть не может. Открытый ключ нужен обработчику, чтобы при
 * запуске проверить пару: иначе ни одно письмо не уйдёт, а заметно это станет
 * только вечером. Обработчик — один на сайт; второй, запущенный по ошибке,
 * писем не теряет и одно задание дважды не шлёт (ADR 0018).
 *
 * Он же рассылает уведомления слушателям (ADR 0020): о записях «Новостей» —
 * сразу, сводку о новых уроках и повторении тестов — в 19:00 по времени сайта.
 * Push — если заданы ключи VAPID (pnpm push:keys); без них уходят только письма.
 * Закрытый ключ VAPID есть только у обработчика, сайту нужен лишь открытый.
 */
const REQUIRED = [
  'DATABASE_URL',
  'APP_URL',
  'QUESTION_AUTHOR_PUBLIC_KEY',
  'QUESTION_AUTHOR_PRIVATE_KEY',
] as const;

/**
 * Настройка неверна, обработчик сейчас выйдет (и Docker будет запускать его
 * снова). Отметка о сбое — чтобы кабинет сказал о нём сразу, а не через пять
 * минут молчания и не «служба не отвечает». Базы нет — отметиться негде.
 */
async function misconfigured(message: string): Promise<number> {
  console.error(message);
  const url = process.env.DATABASE_URL;
  if (url) {
    const db = createDb(url, { max: 1 });
    await beat(db, 'notify', { ok: false, error: 'config' }).catch(() => undefined);
    await db.$client.end();
  }
  return 1;
}

async function main(): Promise<number> {
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    return misconfigured(
      `В .env не заданы: ${missing.join(', ')}. Ключи вопросов печатает pnpm questions:keys`,
    );
  }
  const env = process.env as unknown as Record<(typeof REQUIRED)[number], string>;
  let privateKey: ReturnType<typeof authorPrivateKey>;
  try {
    privateKey = authorPrivateKey(env.QUESTION_AUTHOR_PRIVATE_KEY);
  } catch (error) {
    // в тексте ошибки только вид ключа, самого ключа нет
    return misconfigured((error as Error).message);
  }
  // открытый ключ сайта должен быть парой к этому закрытому, иначе ни одно письмо не уйдёт
  if (env.QUESTION_AUTHOR_PUBLIC_KEY !== authorPublicKeyOf(privateKey)) {
    return misconfigured(
      'QUESTION_AUTHOR_PUBLIC_KEY и QUESTION_AUTHOR_PRIVATE_KEY не пара: задайте сайту и обработчику обе строки из одного запуска pnpm questions:keys',
    );
  }
  const mailer = mailerFrom(process.env);
  if (!mailer) {
    return misconfigured('В .env нет SMTP_HOST, SMTP_PORT или MAIL_FROM: письма отправить нельзя');
  }
  // push: обе строки или ни одной; повреждённые ключи — сразу ошибка, а не тишина
  const pushPublic = process.env.PUSH_VAPID_PUBLIC_KEY;
  const pushPrivate = process.env.PUSH_VAPID_PRIVATE_KEY;
  let push: VapidKeys | null = null;
  if (pushPublic || pushPrivate) {
    if (!pushPublic || !pushPrivate) {
      return misconfigured(
        'Для push нужны обе строки: PUSH_VAPID_PUBLIC_KEY и PUSH_VAPID_PRIVATE_KEY из одного запуска pnpm push:keys',
      );
    }
    try {
      push = vapidKeys(pushPublic, pushPrivate);
    } catch (error) {
      // в тексте ошибки только вид ключа, самого ключа нет
      return misconfigured((error as Error).message);
    }
  }
  const db = createDb(env.DATABASE_URL, { max: 4 });
  const appUrl = env.APP_URL.replace(/\/+$/, '');
  const notifier = createQuestionNotifier({ db, privateKey, mailer, appUrl });
  const dispatcher = createNotifyDispatcher({ db, mailer, appUrl, push });
  // журнал: только счётчики, без id, адресов и текстов
  const log = (message: string) => console.warn(`${new Date().toISOString()} ${message}`);

  let stopping = false;
  const stop = () => {
    stopping = true;
    log('остановка после текущего прохода');
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  log('обработчик уведомлений запущен');
  if (!push) log('push выключен: нет ключей VAPID (pnpm push:keys), уходят только письма');
  // Состояние для кабинета считается по базе: не тот ключ, письма ждут повтора
  // после сбоя почты. Поэтому оно не теряется при перезапуске и не стирается
  // письмом другому человеку. Ошибка прохода (база) — поверх него, до первого
  // прохода без ошибки. В журнал и в отметку — только код, без запроса.
  let failure: string | null = null;
  let health: NotifyHealth = { unreadable: 0, retrying: 0 };
  const codeOf = (error: unknown) =>
    (error instanceof NotifyFailure || error instanceof DispatchFailure) && error.code
      ? `db_${error.code}`
      : (error as Error).name;
  /** Вопросы и уведомления слушателям: что ждёт повтора — вместе. */
  const check = async (): Promise<NotifyHealth> => {
    const [questions, notices] = await Promise.all([notifier.health(), dispatcher.retrying()]);
    return { ...questions, retrying: questions.retrying + notices };
  };
  try {
    health = await check();
  } catch (error) {
    failure = codeOf(error);
  }
  const stopBeat = startHeartbeat(db, 'notify', () => {
    const error =
      failure ?? (health.unreadable > 0 ? 'question_key' : health.retrying > 0 ? 'mail' : null);
    return error ? { ok: false, error } : { ok: true };
  });
  while (!stopping) {
    let busy = false;
    try {
      // остановка — после текущего письма, остальные письма пачки сразу свободны
      const run: NotifyRun = await notifier.runOnce({ stop: () => stopping });
      busy = run.sent + run.skipped + run.retried + run.dropped + run.keyErrors > 0;
      if (busy) {
        log(
          `писем: ${run.sent}, пропущено: ${run.skipped}, повтор: ${run.retried}, ` +
            `не отправлено: ${run.dropped}, не тот ключ: ${run.keyErrors}`,
        );
      }
      // пачку решают раз в вечер: строка — в тот вечер, когда она решила ждать
      if (run.waiting > 0) log(`ждут пачки: ${run.waiting}`);
      if (!stopping) {
        const d: DispatchRun = await dispatcher.runOnce({ stop: () => stopping });
        const handled = d.delivered + d.skipped + d.retried + d.dropped;
        if (handled > 0) busy = true;
        if (handled + d.digests + d.gone + d.refused > 0) {
          log(
            `уведомления: сводок ${d.digests}, доставлено ${d.delivered} ` +
              `(писем ${d.emails}, push ${d.pushes}), пропущено ${d.skipped}, ` +
              `повтор ${d.retried}, снято ${d.dropped}, нет такого адреса ${d.rejected}, отписано браузеров ${d.gone}, ` +
              `отказов служб push ${d.refused}`,
          );
        }
        // все службы push отказывают — скорее всего, ключи VAPID или часы сервера
        if (d.refused > 0 && d.pushes === 0) {
          log('службы push отказывают: проверьте ключи VAPID (pnpm push:keys) и часы сервера');
        }
      }
      health = await check();
      failure = null;
    } catch (error) {
      failure = codeOf(error);
      log(`ошибка прохода: ${failure}`);
    }
    // очередь не пуста — сразу следующий проход; иначе раз в 15 секунд
    for (let i = 0; i < (busy ? 1 : 15) && !stopping; i++) await sleep(1000);
  }
  stopBeat();
  await db.$client.end();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error('обработчик уведомлений остановился:', (error as Error).name);
    process.exit(1);
  },
);
