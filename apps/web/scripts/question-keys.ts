import { generateAuthorKeys } from '../server/question-crypto';

/**
 * Ключи связи «вопрос → автор» (ADR 0018): pnpm questions:keys
 *
 * Печатает новую пару для .env. Открытый ключ (qpk1_…) нужен сайту и
 * обработчику уведомлений (pnpm notify:worker), закрытый (qsk1_…) — только
 * обработчику. На сервере закрытый ключ передавайте только службе уведомлений,
 * не сайту. Потеря закрытого ключа не ломает вопросы, но письма об ответах на
 * старые вопросы перестанут доходить.
 */
const { publicKey, privateKey } = generateAuthorKeys();
// строки для .env — в stdout, чтобы их можно было дописать: pnpm --silent questions:keys >> .env
process.stdout.write(
  [
    '# Связь «вопрос → автор» (ADR 0018). Закрытый ключ — только для notify:worker.',
    `QUESTION_AUTHOR_PUBLIC_KEY=${publicKey}`,
    `QUESTION_AUTHOR_PRIVATE_KEY=${privateKey}`,
    '',
  ].join('\n'),
);
