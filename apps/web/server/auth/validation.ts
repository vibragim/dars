import { z } from 'zod';
import { LOCALES } from '@it/shared';
import { safeReturn } from '@/lib/return-to';

/** Email в нижнем регистре без пробелов; длина по RFC 5321. */
export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ pattern: z.regexes.html5Email }));

/** Куда вернуть после письма: только страница своего сайта, иначе — никуда. */
const Next = z
  .string()
  .max(500)
  .nullish()
  .transform((v) => safeReturn(v));

const Password = z.string().min(1).max(256);

export const RegisterInput = z.object({
  email: EmailSchema,
  password: Password,
  locale: z.enum(LOCALES).optional(),
  /** Отдельная отметка в форме: без согласия аккаунт не создаётся. */
  consent: z.literal(true),
  captchaToken: z.string().max(4096).optional(),
  next: Next,
});

export const LoginInput = z.object({
  email: EmailSchema,
  password: Password,
  captchaToken: z.string().max(4096).optional(),
  /** Нужно, только если почта не подтверждена: ссылка в новом письме вернёт сюда. */
  next: Next,
});

export const EmailOnlyInput = z.object({ email: EmailSchema, next: Next });

export const TokenInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

/** Подтверждение почты: ссылка и пароль той же регистрации. */
export const VerifyInput = TokenInput.extend({ password: Password });

export const ResetInput = TokenInput.extend({ password: Password });

/** Код из письма: пробелы от вставки не мешают. */
export const CodeInput = z.object({
  code: z
    .string()
    .max(20)
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6}$/)),
});

export const ChangePasswordInput = z.strictObject({ current: Password, password: Password });
