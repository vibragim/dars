import { parseArgs } from 'node:util';
import { createDb } from '@it/db';
import { createOwnerLink } from '../server/auth/owner';
import { EmailSchema } from '../server/auth/validation';

/** pnpm owner:create --email lecturer@example.ru */
const ERRORS = {
  email_taken:
    'Этот адрес уже занят обычным аккаунтом слушателя. Укажите другой адрес для преподавателя.',
  owner_has_other_email:
    'У преподавателя уже есть вход с другим адресом. Если он забыл пароль, повторите команду с тем адресом.',
};

/** Код выхода: по нему программа-установщик объясняет ошибку (deploy/site.sh). */
const EXIT_CODES = { email_taken: 2, owner_has_other_email: 3 };

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: { email: { type: 'string' } },
  });
  const email = EmailSchema.safeParse(values.email);
  if (!email.success) {
    console.error('Укажите почту преподавателя: pnpm owner:create --email адрес@почты');
    return 1;
  }
  const { DATABASE_URL, APP_URL } = process.env;
  if (!DATABASE_URL || !APP_URL) {
    console.error('В .env нужны DATABASE_URL и APP_URL');
    return 1;
  }
  const db = createDb(DATABASE_URL, { max: 1 });
  try {
    const result = await createOwnerLink({ db, appUrl: APP_URL, email: email.data });
    if (!result.ok) {
      console.error(ERRORS[result.error]);
      return EXIT_CODES[result.error];
    }
    console.warn(
      `Откройте ссылку и задайте пароль. Она одноразовая и действует 1 час, никому её не пересылайте:\n${result.url}`,
    );
    return 0;
  } finally {
    await db.$client.end();
  }
}

process.exitCode = await main();
