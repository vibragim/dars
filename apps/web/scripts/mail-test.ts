import { mailProblem } from '../server/mail/mail-problem';
import { mailerFrom } from '../server/mail/mailer';

/**
 * Пробное письмо перед подключением почты (deploy/site.sh): настройки — из окружения,
 * получатель — MAIL_TEST_TO. В stdout одно слово: ok или что не так.
 */
async function main(): Promise<string> {
  const mailer = mailerFrom(process.env);
  const to = process.env.MAIL_TEST_TO;
  if (!mailer || !to) return 'settings';
  try {
    await mailer.send({
      to,
      subject: 'Почта сайта подключена',
      text: `Это пробное письмо. Раз вы его читаете, почта сайта ${process.env.APP_URL ?? ''} работает: слушатели могут регистрироваться и получать письма.`,
    });
    return 'ok';
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'mail failed');
    return mailProblem(error);
  }
}

const result = await main();
process.stdout.write(`${result}\n`);
process.exitCode = result === 'ok' ? 0 : 1;
