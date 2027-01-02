import { and, eq, gt, isNotNull, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import type { Locale } from '@it/shared';
import { CONSENT_VERSION } from '@/lib/privacy';
import { audit } from '../audit';
import { hmac, mailCode, randomToken, safeEqual, sha256 } from '../crypto';
import { networkOf } from '../network';
import type { Mailer } from '../mail/mailer';
import { renderMail, type MailBrand, type MailKind, type MailParams } from '../mail/templates';
import {
  burnPasswordCheck,
  checkNewPassword,
  hashPassword,
  verifyPassword,
  type PasswordProblem,
} from './password';
import { createSession, deleteUserSessions } from './session';
import {
  allowCode,
  allowMail,
  beginLogin,
  checkLogin,
  clearCodes,
  recordLoginSuccess,
} from './throttle';

const { authIdentities, emailTokens, sessions, trustedDevices, users } = schema;

const VERIFY_TTL_MS = 24 * 3_600_000;
const RESET_TTL_MS = 3_600_000;
/** Код из письма короткий, поэтому живёт недолго и даёт мало попыток (ADR 0033). */
export const CODE_TTL_MS = 15 * 60_000;
export const CODE_ATTEMPTS = 5;
type Purpose = (typeof emailTokens.$inferSelect)['purpose'];

export type CaptchaVerifier = (token: string | undefined, ip: string) => Promise<boolean>;

export type AuthDeps = {
  db: Database;
  mailer: Mailer;
  appUrl: string;
  secret: string;
  /** Язык, название и приветствие сайта для писем человеку с этим языком. */
  brand: (locale: Locale) => Promise<MailBrand>;
  verifyCaptcha: CaptchaVerifier;
  /** Можно ли создавать новые аккаунты (указан оператор персональных данных). */
  registrationOpen: () => Promise<boolean>;
  /** Время для писем: «1 января 2027 г., 19:30 (Москва)». */
  formatTime?: (at: Date, locale: Locale) => Promise<string>;
  now?: () => Date;
};

/**
 * Адрес успел занять соседний запрос. Своя ошибка, а не tx.rollback(): в сборке
 * сайта drizzle может оказаться в двух экземплярах, и instanceof его не узнаёт.
 */
class EmailTaken extends Error {}

export type ClientInfo = {
  ip: string;
  /** «Chrome, Windows» — для списка устройств и письма о новом входе. */
  device?: string;
};

export type RegisterResult =
  | { ok: true }
  | {
      ok: false;
      error: PasswordProblem | 'captcha_required' | 'rate_limited' | 'registration_closed';
    };
export type VerifyResult =
  | { ok: true; token: string; expiresAt: Date; userId: string }
  | { ok: false; error: 'invalid_token' | 'wrong_password' };
/** Чужой, неверный или старый код отвечают одинаково: билет есть и у того, чей адрес уже занят. */
export type CodeResult =
  | { ok: true; token: string; expiresAt: Date; userId: string }
  | { ok: false; error: 'code_rejected' };
export type ChangePasswordResult =
  | { ok: true }
  | { ok: false; error: PasswordProblem | 'no_password' | 'wrong_password' }
  | { ok: false; error: 'locked'; retryAfterSec: number };
export type LoginResult =
  | { ok: true; token: string; expiresAt: Date; userId: string }
  | { ok: false; error: 'invalid_credentials' | 'captcha_required' | 'email_not_verified' }
  | { ok: false; error: 'locked'; retryAfterSec: number };

export function createEmailAuth(deps: AuthDeps) {
  const { db, mailer, appUrl, secret } = deps;
  const now = deps.now ?? (() => new Date());
  const ipKey = (ip: string) => hmac(secret, `ip:${networkOf(ip)}`);
  const emailKey = (email: string) => hmac(secret, `email:${email}`);

  /** Ссылка из письма; next — куда вернуть человека потом (уже проверенный адрес сайта). */
  const mailLink = (page: string, token: string, next?: string | null) =>
    `${appUrl}/auth/${page}${next ? `?next=${encodeURIComponent(next)}` : ''}#${token}`;

  async function sendMail(to: string, kind: MailKind, locale: Locale, params: MailParams) {
    await mailer.send({ to, ...renderMail(kind, params, await deps.brand(locale)) });
  }

  /** Письмо-извещение: его сбой не должен отменять то, о чём оно сообщает. */
  async function notify(userId: string, kind: 'newDevice' | 'passwordChanged', device?: string) {
    try {
      const [to] = await db
        .select({ email: authIdentities.subject, locale: users.locale })
        .from(authIdentities)
        .innerJoin(users, eq(users.id, authIdentities.userId))
        .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'email')));
      if (!to) return;
      const at = now();
      const when = deps.formatTime ? await deps.formatTime(at, to.locale) : at.toISOString();
      await sendMail(to.email, kind, to.locale, {
        link: `${appUrl}/auth/forgot`,
        when,
        ...(device ? { device } : {}),
      });
    } catch (error) {
      // без адреса: журнал сервера — не место для персональных данных
      console.error('auth notice failed', { kind, name: (error as Error)?.name });
    }
  }

  const codeHashOf = (ticket: string, code: string) => hmac(secret, `signup:${ticket}:${code}`);

  async function issueToken(userId: string, purpose: Purpose): Promise<string> {
    const token = randomToken();
    const ttl = purpose === 'verify' ? VERIFY_TTL_MS : RESET_TTL_MS;
    await db.insert(emailTokens).values({
      userId,
      purpose,
      tokenHash: sha256(token),
      expiresAt: new Date(now().getTime() + ttl),
    });
    return token;
  }

  /**
   * Письмо с подтверждением: ссылка и, если есть билет браузера, код. Прежний код
   * того же билета гаснет: действует код из последнего письма.
   */
  async function sendVerify(p: {
    userId: string;
    email: string;
    locale: Locale;
    passwordHash: string;
    ticket?: string | undefined;
    next?: string | null | undefined;
  }): Promise<void> {
    const at = now().getTime();
    const token = randomToken();
    const code = p.ticket ? mailCode() : undefined;
    await db.transaction(async (tx) => {
      if (p.ticket) {
        await tx
          .update(emailTokens)
          .set({ codeHash: null })
          .where(eq(emailTokens.ticketHash, sha256(p.ticket)));
      }
      await tx.insert(emailTokens).values({
        userId: p.userId,
        purpose: 'verify',
        tokenHash: sha256(token),
        passwordHash: p.passwordHash,
        expiresAt: new Date(at + VERIFY_TTL_MS),
        ...(p.ticket && code
          ? {
              ticketHash: sha256(p.ticket),
              codeHash: codeHashOf(p.ticket, code),
              codeExpiresAt: new Date(at + CODE_TTL_MS),
            }
          : {}),
      });
    });
    await sendMail(p.email, 'verify', p.locale, {
      link: mailLink('verify', token, p.next),
      ...(code ? { code } : {}),
    });
  }

  /** Письмо регистрации открыто: закрепить адрес с паролем этой регистрации и войти. */
  async function confirmEmail(
    claim: SQL,
    passwordHash: string,
    device: string | undefined,
  ): Promise<{ token: string; expiresAt: Date; userId: string } | null> {
    const userId = await db.transaction(async (tx) => {
      const [used] = await tx
        .update(emailTokens)
        .set({ usedAt: now() })
        .where(
          and(
            claim,
            eq(emailTokens.purpose, 'verify'),
            isNull(emailTokens.usedAt),
            gt(emailTokens.expiresAt, now()),
          ),
        )
        .returning({ userId: emailTokens.userId });
      if (!used) return null;
      const { userId } = used;
      // адрес уже подтвердило другое письмо: старая ссылка пароль не меняет
      const confirmed = await tx
        .update(authIdentities)
        .set({ emailVerifiedAt: now(), passwordHash })
        .where(
          and(
            eq(authIdentities.userId, userId),
            eq(authIdentities.provider, 'email'),
            isNull(authIdentities.emailVerifiedAt),
          ),
        )
        .returning({ id: authIdentities.id });
      if (confirmed.length === 0) return null;
      // письма прежних регистраций гаснут, чужие сеансы завершаются
      await tx
        .update(emailTokens)
        .set({ usedAt: now() })
        .where(
          and(
            eq(emailTokens.userId, userId),
            eq(emailTokens.purpose, 'verify'),
            isNull(emailTokens.usedAt),
          ),
        );
      await deleteUserSessions(tx, userId);
      await audit(tx, {
        actorId: userId,
        action: 'auth.email_verified',
        entity: 'user',
        entityId: userId,
      });
      return userId;
    });
    return userId ? { ...(await createSession(db, userId, now(), { device })), userId } : null;
  }

  async function findEmailIdentity(email: string) {
    const [row] = await db
      .select({
        identityId: authIdentities.id,
        userId: authIdentities.userId,
        passwordHash: authIdentities.passwordHash,
        emailVerifiedAt: authIdentities.emailVerifiedAt,
        locale: users.locale,
        role: users.role,
        status: users.status,
        deletedAt: users.deletedAt,
      })
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(and(eq(authIdentities.provider, 'email'), eq(authIdentities.subject, email)));
    return row;
  }

  /** Использовать токен письма: true, если он действителен; токен гасится атомарно. */
  async function consumeToken(
    w: Pick<Database, 'update'>,
    token: string,
    purpose: Purpose,
  ): Promise<{ userId: string; passwordHash: string | null } | null> {
    const [row] = await w
      .update(emailTokens)
      .set({ usedAt: now() })
      .where(
        and(
          eq(emailTokens.tokenHash, sha256(token)),
          eq(emailTokens.purpose, purpose),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, now()),
        ),
      )
      .returning({ userId: emailTokens.userId, passwordHash: emailTokens.passwordHash });
    return row ?? null;
  }

  return {
    /**
     * Регистрация. Ответ одинаковый, есть такой email или нет: владельцу
     * существующего аккаунта уходит письмо «вы уже зарегистрированы».
     * Согласие на обработку данных проверяет вход API (RegisterInput), здесь оно
     * записывается вместе с редакцией текста.
     */
    async register(
      input: {
        email: string;
        password: string;
        locale: Locale;
        next?: string | null;
        /** Билет браузера: с ним письмо несёт и код. Выдаётся всем, занят адрес или нет. */
        ticket?: string;
        captchaToken?: string | undefined;
      },
      client: ClientInfo,
    ): Promise<RegisterResult> {
      if (!(await deps.registrationOpen())) return { ok: false, error: 'registration_closed' };
      const problem = checkNewPassword(input.password, input.email);
      if (problem) return { ok: false, error: problem };
      // письма уходят на любой введённый адрес: без проверки их рассылал бы робот
      if (!(await deps.verifyCaptcha(input.captchaToken, client.ip))) {
        return { ok: false, error: 'captcha_required' };
      }
      if (!(await allowMail(db, emailKey(input.email), ipKey(client.ip), now()))) {
        return { ok: false, error: 'rate_limited' };
      }

      const passwordHash = await hashPassword(input.password);
      const consent = { consentVersion: CONSENT_VERSION, consentAt: now() };
      const existing = await findEmailIdentity(input.email);
      if (existing) {
        // вход команды выдаёт owner:create: регистрация с сайта его пароль не меняет
        if (existing.emailVerifiedAt || existing.role !== 'listener') {
          await sendMail(input.email, 'alreadyRegistered', existing.locale, {
            link: `${appUrl}/auth/forgot`,
          });
        } else {
          // Адрес ещё ничей: прежнюю регистрацию мог сделать кто угодно. Пароль едет
          // вместе с письмом и начнёт действовать, когда откроют именно его ссылку.
          await db
            .update(authIdentities)
            .set({ passwordHash })
            .where(
              and(
                eq(authIdentities.id, existing.identityId),
                isNull(authIdentities.emailVerifiedAt),
              ),
            );
          await db.update(users).set(consent).where(eq(users.id, existing.userId));
          await sendVerify({
            ...input,
            userId: existing.userId,
            locale: existing.locale,
            passwordHash,
          });
        }
        return { ok: true };
      }

      const created = await db
        .transaction(async (tx) => {
          const [user] = await tx
            .insert(users)
            .values({ locale: input.locale, ...consent })
            .returning({ id: users.id });
          if (!user) throw new Error('user insert failed');
          const inserted = await tx
            .insert(authIdentities)
            .values({
              userId: user.id,
              provider: 'email',
              subject: input.email,
              email: input.email,
              passwordHash,
            })
            .onConflictDoNothing()
            .returning({ id: authIdentities.id });
          if (inserted.length === 0) {
            // Параллельная регистрация с тем же email: откатываем пользователя.
            throw new EmailTaken();
          }
          await audit(tx, {
            actorId: user.id,
            action: 'auth.register',
            entity: 'user',
            entityId: user.id,
            ipHash: ipKey(client.ip),
          });
          return user.id;
        })
        .catch((error: unknown) => {
          if (error instanceof EmailTaken) return null;
          throw error;
        });
      if (created) {
        await sendVerify({ ...input, userId: created, passwordHash });
      }
      return { ok: true };
    },

    /**
     * Подтвердить почту и сразу войти. Кроме ссылки нужен пароль той регистрации,
     * из письма которой она открыта: на чужую почту может зарегистрироваться
     * посторонний, и письма с виду одинаковые. Открыв не то письмо, владелец
     * адреса чужой пароль не закрепит, а ссылка останется годной.
     */
    async verifyEmail(token: string, password: string, device?: string): Promise<VerifyResult> {
      const invalid = { ok: false, error: 'invalid_token' } as const;
      const [pending] = await db
        .select({ own: emailTokens.passwordHash, current: authIdentities.passwordHash })
        .from(emailTokens)
        .innerJoin(
          authIdentities,
          and(eq(authIdentities.userId, emailTokens.userId), eq(authIdentities.provider, 'email')),
        )
        .innerJoin(users, eq(users.id, emailTokens.userId))
        .where(
          and(
            eq(emailTokens.tokenHash, sha256(token)),
            eq(emailTokens.purpose, 'verify'),
            isNull(emailTokens.usedAt),
            gt(emailTokens.expiresAt, now()),
            isNull(authIdentities.emailVerifiedAt),
            eq(users.status, 'active'),
            isNull(users.deletedAt),
          ),
        );
      const passwordHash = pending?.own ?? pending?.current;
      if (!passwordHash) return invalid;
      if (!(await verifyPassword(passwordHash, password))) {
        return { ok: false, error: 'wrong_password' };
      }
      const session = await confirmEmail(
        eq(emailTokens.tokenHash, sha256(token)),
        passwordHash,
        device,
      );
      return session ? { ok: true, ...session } : invalid;
    },

    /**
     * Код из письма. Пароль второй раз не нужен: билет лежит в том же браузере, где
     * пароль придумали, и код подходит только к письму этой регистрации. Попытка
     * считается до сравнения, поэтому одновременные запросы лишних не дают.
     */
    async verifyCode(
      p: { ticket: string; email: string; code: string },
      device?: string,
    ): Promise<CodeResult> {
      const rejected = { ok: false, error: 'code_rejected' } as const;
      const key = emailKey(p.email);
      const [row] = await db
        .update(emailTokens)
        .set({ codeAttempts: sql`${emailTokens.codeAttempts} + 1` })
        .where(
          and(
            eq(emailTokens.ticketHash, sha256(p.ticket)),
            eq(emailTokens.purpose, 'verify'),
            isNull(emailTokens.usedAt),
            isNotNull(emailTokens.codeHash),
            gt(emailTokens.codeExpiresAt, now()),
            lt(emailTokens.codeAttempts, CODE_ATTEMPTS),
          ),
        )
        .returning({
          id: emailTokens.id,
          userId: emailTokens.userId,
          codeHash: emailTokens.codeHash,
          passwordHash: emailTokens.passwordHash,
        });
      if (!row?.codeHash || !row.passwordHash) return rejected;
      // считаем только попытки к настоящим письмам: пустыми запросами чужой адрес не закрыть
      if (!(await allowCode(db, key, now()))) return rejected;
      if (!safeEqual(row.codeHash, codeHashOf(p.ticket, p.code))) return rejected;
      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, row.userId), eq(users.status, 'active'), isNull(users.deletedAt)));
      if (!user) return rejected;
      const session = await confirmEmail(eq(emailTokens.id, row.id), row.passwordHash, device);
      if (!session) return rejected;
      await clearCodes(db, key);
      return { ok: true, ...session };
    },

    /** «Прислать ещё раз» на экране кода. Занят адрес или нет, ответ не выдаёт. */
    async resendCode(
      p: { ticket: string; email: string; next?: string | null },
      client: ClientInfo,
    ): Promise<{ ok: true } | { ok: false; error: 'rate_limited' }> {
      if (!(await allowMail(db, emailKey(p.email), ipKey(client.ip), now()))) {
        return { ok: false, error: 'rate_limited' };
      }
      const identity = await findEmailIdentity(p.email);
      if (!identity) return { ok: true };
      const [mine] = await db
        .select({ passwordHash: emailTokens.passwordHash })
        .from(emailTokens)
        .where(
          and(
            eq(emailTokens.ticketHash, sha256(p.ticket)),
            eq(emailTokens.userId, identity.userId),
            isNull(emailTokens.usedAt),
            gt(emailTokens.expiresAt, now()),
          ),
        )
        .limit(1);
      if (!identity.emailVerifiedAt && mine?.passwordHash) {
        await sendVerify({
          ...p,
          userId: identity.userId,
          locale: identity.locale,
          passwordHash: mine.passwordHash,
        });
      } else if (identity.emailVerifiedAt) {
        await sendMail(p.email, 'alreadyRegistered', identity.locale, {
          link: `${appUrl}/auth/forgot`,
        });
      }
      return { ok: true };
    },

    /** Вошли с верным паролем, а почта не подтверждена: новое письмо с кодом для этого браузера. */
    async resumeSignup(
      p: { ticket: string; email: string; password: string; next?: string | null },
      client: ClientInfo,
    ): Promise<{ ok: true } | { ok: false; error: 'email_not_verified' | 'rate_limited' }> {
      const identity = await findEmailIdentity(p.email);
      if (
        !identity?.passwordHash ||
        identity.emailVerifiedAt ||
        !(await verifyPassword(identity.passwordHash, p.password))
      ) {
        return { ok: false, error: 'email_not_verified' };
      }
      if (!(await allowMail(db, emailKey(p.email), ipKey(client.ip), now()))) {
        return { ok: false, error: 'rate_limited' };
      }
      await sendVerify({
        ticket: p.ticket,
        email: p.email,
        next: p.next,
        userId: identity.userId,
        locale: identity.locale,
        passwordHash: identity.passwordHash,
      });
      return { ok: true };
    },

    /** Ссылка из письма «вход приостановлен»: снимает паузу, пароль не меняет. */
    async unlock(token: string): Promise<boolean> {
      const used = await consumeToken(db, token, 'unlock');
      if (!used) return false;
      const [identity] = await db
        .select({ email: authIdentities.subject })
        .from(authIdentities)
        .where(and(eq(authIdentities.userId, used.userId), eq(authIdentities.provider, 'email')));
      if (!identity) return false;
      await recordLoginSuccess(db, emailKey(identity.email));
      await audit(db, {
        actorId: used.userId,
        action: 'auth.unlocked',
        entity: 'user',
        entityId: used.userId,
      });
      return true;
    },

    async login(
      input: { email: string; password: string; captchaToken?: string | undefined },
      client: ClientInfo,
    ): Promise<LoginResult> {
      const t = now();
      const accountKey = emailKey(input.email);
      const ip = ipKey(client.ip);
      const gate = await checkLogin(db, accountKey, ip, t);
      if (gate.kind === 'locked')
        return { ok: false, error: 'locked', retryAfterSec: gate.retryAfterSec };
      const passed = () => deps.verifyCaptcha(input.captchaToken, client.ip);
      if (gate.captchaRequired && !(await passed())) {
        return { ok: false, error: 'captcha_required' };
      }
      const attempt = await beginLogin(db, accountKey, ip, t);
      if (attempt.kind === 'locked')
        return { ok: false, error: 'locked', retryAfterSec: attempt.retryAfterSec };
      // пока смотрели на счётчик, его подняли соседние запросы: капча нужна и здесь
      if (attempt.captchaRequired && !gate.captchaRequired && !(await passed())) {
        await attempt.cancel();
        return { ok: false, error: 'captcha_required' };
      }

      const identity = await findEmailIdentity(input.email);
      const usable =
        identity && identity.passwordHash && identity.status === 'active' && !identity.deletedAt;
      const valid = usable
        ? await verifyPassword(identity.passwordHash!, input.password)
        : (await burnPasswordCheck(input.password), false);

      if (!valid || !identity) {
        const { accountLockedMs } = attempt; // неудача уже посчитана
        await audit(db, {
          actorId: identity?.userId ?? null,
          action: 'auth.login_failed',
          entity: 'user',
          entityId: identity?.userId ?? null,
          ipHash: ip,
        });
        if (accountLockedMs && identity) {
          await sendMail(input.email, 'locked', identity.locale, {
            minutes: Math.round(accountLockedMs / 60_000),
            link: `${appUrl}/auth/unlock#${await issueToken(identity.userId, 'unlock')}`,
          });
        }
        return { ok: false, error: 'invalid_credentials' };
      }

      await attempt.succeed();
      // пароль верный, но адрес не подтверждён: войти нельзя, письмо можно прислать ещё раз
      if (!identity.emailVerifiedAt) return { ok: false, error: 'email_not_verified' };
      // Пока пароль проверяли, его могли сбросить: сеанс создаётся, только если
      // пароль всё ещё тот же. Строка занята до конца транзакции, поэтому сброс
      // либо уже виден здесь, либо дождётся и завершит этот сеанс вместе с другими.
      const session = await db.transaction(async (tx) => {
        const same = await tx
          .update(authIdentities)
          .set({ lastUsedAt: t })
          .where(
            and(
              eq(authIdentities.id, identity.identityId),
              eq(authIdentities.passwordHash, identity.passwordHash!),
            ),
          )
          .returning({ id: authIdentities.id });
        return same.length === 1
          ? createSession(tx, identity.userId, t, { device: client.device })
          : null;
      });
      if (!session) return { ok: false, error: 'invalid_credentials' };
      await audit(db, {
        actorId: identity.userId,
        action: 'auth.login',
        entity: 'user',
        entityId: identity.userId,
        ipHash: ip,
      });
      return { ok: true, ...session, userId: identity.userId };
    },

    /** Запрос сброса. Ответ всегда одинаковый. */
    async requestPasswordReset(
      email: string,
      client: ClientInfo,
      next?: string | null,
    ): Promise<{ ok: true } | { ok: false; error: 'rate_limited' }> {
      if (!(await allowMail(db, emailKey(email), ipKey(client.ip), now())))
        return { ok: false, error: 'rate_limited' };
      const identity = await findEmailIdentity(email);
      if (identity && identity.status === 'active' && !identity.deletedAt) {
        const token = await issueToken(identity.userId, 'reset');
        await sendMail(email, 'reset', identity.locale, {
          link: mailLink('reset', token, next),
        });
      }
      return { ok: true };
    },

    async resetPassword(
      token: string,
      password: string,
      client: ClientInfo,
    ): Promise<{ ok: true } | { ok: false; error: PasswordProblem | 'invalid_token' }> {
      const tokenHash = sha256(token);
      const [pending] = await db
        .select({ userId: emailTokens.userId, email: authIdentities.subject })
        .from(emailTokens)
        .innerJoin(
          authIdentities,
          and(eq(authIdentities.userId, emailTokens.userId), eq(authIdentities.provider, 'email')),
        )
        .where(
          and(
            eq(emailTokens.tokenHash, tokenHash),
            eq(emailTokens.purpose, 'reset'),
            isNull(emailTokens.usedAt),
            gt(emailTokens.expiresAt, now()),
          ),
        );
      if (!pending) return { ok: false, error: 'invalid_token' };
      const problem = checkNewPassword(password, pending.email);
      if (problem) return { ok: false, error: problem };

      const used = await consumeToken(db, token, 'reset');
      if (!used) return { ok: false, error: 'invalid_token' };
      const { userId } = used;
      const passwordHash = await hashPassword(password);
      await db.transaction(async (tx) => {
        await tx
          .update(authIdentities)
          .set({ passwordHash, emailVerifiedAt: now() }) // письмо дошло — адрес подтверждён
          .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'email')));
        await tx
          .update(emailTokens)
          .set({ usedAt: now() })
          .where(
            and(
              eq(emailTokens.userId, userId),
              ne(emailTokens.purpose, 'unlock'),
              isNull(emailTokens.usedAt),
            ),
          );
        await deleteUserSessions(tx, userId);
        await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
        await audit(tx, {
          actorId: userId,
          action: 'auth.password_reset',
          entity: 'user',
          entityId: userId,
          ipHash: ipKey(client.ip),
        });
      });
      await recordLoginSuccess(db, emailKey(pending.email));
      await notify(userId, 'passwordChanged');
      return { ok: true };
    },

    /**
     * Сменить пароль из профиля. Остаётся только сеанс, из которого меняли: если
     * пароль узнал чужой, на его устройстве вход закончится.
     */
    async changePassword(
      user: { userId: string; sessionId: string },
      input: { current: string; password: string },
      client: ClientInfo,
    ): Promise<ChangePasswordResult> {
      const [identity] = await db
        .select({
          id: authIdentities.id,
          email: authIdentities.subject,
          hash: authIdentities.passwordHash,
        })
        .from(authIdentities)
        .where(and(eq(authIdentities.userId, user.userId), eq(authIdentities.provider, 'email')));
      if (!identity?.hash) return { ok: false, error: 'no_password' };
      const problem = checkNewPassword(input.password, identity.email);
      if (problem) return { ok: false, error: problem };
      // те же паузы, что при входе: открытый чужой сеанс не даёт подбирать пароль
      const attempt = await beginLogin(db, emailKey(identity.email), ipKey(client.ip), now());
      if (attempt.kind === 'locked') {
        return { ok: false, error: 'locked', retryAfterSec: attempt.retryAfterSec };
      }
      const currentHash = identity.hash;
      if (!(await verifyPassword(currentHash, input.current))) {
        return { ok: false, error: 'wrong_password' };
      }
      await attempt.succeed();
      const passwordHash = await hashPassword(input.password);
      const changed = await db.transaction(async (tx) => {
        // пароль успели сменить или сбросить рядом: этот запрос уже не про него
        const same = await tx
          .update(authIdentities)
          .set({ passwordHash })
          .where(
            and(eq(authIdentities.id, identity.id), eq(authIdentities.passwordHash, currentHash)),
          )
          .returning({ id: authIdentities.id });
        if (same.length === 0) return false;
        await tx
          .update(emailTokens)
          .set({ usedAt: now() })
          .where(
            and(
              eq(emailTokens.userId, user.userId),
              eq(emailTokens.purpose, 'reset'),
              isNull(emailTokens.usedAt),
            ),
          );
        await tx
          .delete(sessions)
          .where(and(eq(sessions.userId, user.userId), ne(sessions.id, user.sessionId)));
        await tx.delete(trustedDevices).where(eq(trustedDevices.userId, user.userId));
        await audit(tx, {
          actorId: user.userId,
          action: 'auth.password_changed',
          entity: 'user',
          entityId: user.userId,
          ipHash: ipKey(client.ip),
        });
        return true;
      });
      if (!changed) return { ok: false, error: 'wrong_password' };
      await notify(user.userId, 'passwordChanged');
      return { ok: true };
    },

    /**
     * Метка «это устройство человеку знакомо» для cookie. Зависит от пароля: после
     * его смены другие устройства снова считаются новыми. null — входа по почте нет.
     */
    async deviceTag(userId: string): Promise<string | null> {
      const [row] = await db
        .select({ hash: authIdentities.passwordHash })
        .from(authIdentities)
        .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'email')));
      return row?.hash ? hmac(secret, `device:${userId}:${row.hash}`) : null;
    },

    notifyNewDevice: (userId: string, device: string) => notify(userId, 'newDevice', device),
  };
}

export type EmailAuth = ReturnType<typeof createEmailAuth>;
