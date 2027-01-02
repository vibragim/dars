import { parseArgs } from 'node:util';
import { createDb } from '@it/db';
import { resetMfa } from '../server/auth/mfa';
import { EmailSchema } from '../server/auth/validation';

/** pnpm mfa:reset --email lecturer@example.ru — у человека нет ни телефона, ни кодов восстановления. */
async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: { email: { type: 'string' } },
  });
  const email = EmailSchema.safeParse(values.email);
  if (!email.success) {
    console.error('Укажите почту: pnpm mfa:reset --email адрес@почты');
    return 1;
  }
  const { DATABASE_URL } = process.env;
  if (!DATABASE_URL) {
    console.error('В .env нужен DATABASE_URL');
    return 1;
  }
  const db = createDb(DATABASE_URL, { max: 1 });
  try {
    const result = await resetMfa(db, email.data);
    if (result === 'ok') {
      console.warn(
        'Двухфакторная защита сброшена, все входы завершены. После входа по паролю её нужно настроить заново.',
      );
      return 0;
    }
    console.error(
      result === 'not_found'
        ? 'Человека с такой почтой нет.'
        : 'У этого человека двухфакторная защита не настроена: сбрасывать нечего.',
    );
    return 1;
  } finally {
    await db.$client.end();
  }
}

process.exitCode = await main();
