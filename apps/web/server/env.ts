import 'server-only';
import { z } from 'zod';
import { authorPublicKey } from './question-crypto';
import { isPushPublicKey } from './web-push';

/** С этого начинается AUTH_SECRET в .env.example. */
const EXAMPLE_SECRET_PREFIX = 'dev-only';

function isLocalUrl(url: string): boolean {
  if (!URL.canParse(url)) return false; // об ошибке в адресе сообщит проверка APP_URL
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
}

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_URL: z.string().url(),
    DATABASE_URL: z.string().min(1),
    /** Ключ для HMAC (IP, email в счётчиках). Не меньше 32 байт. */
    AUTH_SECRET: z.string().min(32),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().positive(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    MAIL_FROM: z.string().min(3),
    SMARTCAPTCHA_SERVER_KEY: z.string().optional(),
    /** Публичный ключ виджета (виден в браузере, это не секрет). */
    SMARTCAPTCHA_CLIENT_KEY: z.string().optional(),
    /**
     * Запуск без капчи: только для временного показа, где весь сайт закрыт
     * паролем (deploy/). На открытом сайте не включать.
     */
    CAPTCHA_DISABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** Встроенная капча вместо Yandex SmartCaptcha: ключи не нужны (ADR 0027). */
    CAPTCHA_BUILTIN: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** Только сайт показа: вход по короткому логину (admin → admin@<домен>). */
    DEMO_LOGIN_DOMAIN: z
      .string()
      .regex(/^[a-z0-9-]{1,63}$/)
      .optional(),
    VKID_CLIENT_ID: z.string().optional(),
    YANDEX_CLIENT_ID: z.string().optional(),
    YANDEX_CLIENT_SECRET: z.string().optional(),
    /** Хранилище файлов уроков (S3-совместимое, в РФ). В проде обязательно. */
    S3_ENDPOINT: z.string().url().optional(),
    S3_REGION: z.string().min(1).default('ru-central1'),
    S3_BUCKET: z.string().min(3).optional(),
    S3_ACCESS_KEY: z.string().min(1).optional(),
    S3_SECRET_KEY: z.string().min(1).optional(),
    /** Необязательно: без ключа синхронизация читает RSS (последние ~15 роликов). */
    YOUTUBE_API_KEY: z.string().optional(),
    TELEGRAM_BOT_USERNAME: z
      .string()
      .regex(/^[A-Za-z0-9_]{5,32}$/)
      .optional(),
    /** Открытый ключ связи «вопрос → автор» (pnpm questions:keys); без него приём вопросов закрыт. */
    QUESTION_AUTHOR_PUBLIC_KEY: z
      .string()
      .regex(/^qpk1_[A-Za-z0-9_-]{43}$/, 'run pnpm questions:keys')
      .refine((value) => {
        try {
          return Boolean(authorPublicKey(value));
        } catch {
          return false;
        }
      }, 'not a valid key: run pnpm questions:keys')
      .optional(),
    /** Только для проверки ниже: закрытый ключ нужен одному обработчику уведомлений. */
    QUESTION_AUTHOR_PRIVATE_KEY: z.string().optional(),
    /** Открытый ключ VAPID (pnpm push:keys): его получает браузер; без него push выключены. */
    PUSH_VAPID_PUBLIC_KEY: z
      .string()
      .refine(isPushPublicKey, 'not a valid key: run pnpm push:keys')
      .optional(),
    /** Только для проверки ниже: закрытый ключ VAPID нужен одному обработчику уведомлений. */
    PUSH_VAPID_PRIVATE_KEY: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    // Ключ из .env.example известен всем: с ним чужой расшифрует секреты TOTP и
    // подделает состояние входа. Адрес проверяем тоже, на случай забытого NODE_ENV.
    if (
      env.AUTH_SECRET.startsWith(EXAMPLE_SECRET_PREFIX) &&
      (env.NODE_ENV === 'production' || !isLocalUrl(env.APP_URL))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_SECRET'],
        message: 'replace the example value: openssl rand -base64 48',
      });
    }
    const captchaRequired =
      env.NODE_ENV === 'production' && !env.CAPTCHA_DISABLED && !env.CAPTCHA_BUILTIN;
    if (captchaRequired && !env.SMARTCAPTCHA_SERVER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMARTCAPTCHA_SERVER_KEY'],
        message: 'required in production',
      });
    }
    if (captchaRequired && !env.SMARTCAPTCHA_CLIENT_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMARTCAPTCHA_CLIENT_KEY'],
        message: 'required in production',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      !(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY && env.S3_SECRET_KEY)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_ENDPOINT'],
        message: 'S3_* required in production',
      });
    }
    // С закрытым ключом сайт смог бы открыть связь «вопрос → автор», а её
    // открывает только notify:worker (ADR 0018).
    if (env.NODE_ENV === 'production' && env.QUESTION_AUTHOR_PRIVATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['QUESTION_AUTHOR_PRIVATE_KEY'],
        message: 'give this key only to notify:worker, not to the site',
      });
    }
    // С закрытым ключом VAPID любой, кто прочтёт окружение сайта, смог бы слать
    // уведомления подписчикам от имени сайта; рассылает только notify:worker.
    if (env.NODE_ENV === 'production' && env.PUSH_VAPID_PRIVATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUSH_VAPID_PRIVATE_KEY'],
        message: 'give this key only to notify:worker, not to the site',
      });
    }
    if (env.NODE_ENV === 'production' && !env.APP_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['APP_URL'], message: 'must be https in production' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

/** Пустая строка в .env (`KEY=`) значит «не задано», как в .env.example. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  return EnvSchema.parse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== '')),
  );
}

let cached: Env | undefined;

/** Переменные окружения проверяются один раз; ошибка конфигурации видна сразу. */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
