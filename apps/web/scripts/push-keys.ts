import { generatePushKeys } from '../server/web-push';

/**
 * Ключи VAPID для push-уведомлений (ADR 0020): pnpm push:keys
 *
 * Печатает новую пару для .env. Открытый ключ нужен сайту (его получает браузер
 * при подписке) и обработчику уведомлений, закрытый — только обработчику
 * (pnpm notify:worker). Новая пара делает старые подписки браузеров
 * недействительными: слушателям придётся включить уведомления заново.
 */
const { publicKey, privateKey } = generatePushKeys();
// строки для .env — в stdout, чтобы их можно было дописать: pnpm --silent push:keys >> .env
process.stdout.write(
  [
    '# Push-уведомления (ADR 0020). Закрытый ключ — только для notify:worker.',
    `PUSH_VAPID_PUBLIC_KEY=${publicKey}`,
    `PUSH_VAPID_PRIVATE_KEY=${privateKey}`,
    '',
  ].join('\n'),
);
