import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { createdAt, deletedAt, id, tstz, updatedAt } from './common';
import {
  authProviderEnum,
  emailTokenPurposeEnum,
  localeEnum,
  roleEnum,
  userStatusEnum,
} from './enums';

export const users = pgTable(
  'users',
  {
    id: id(),
    displayName: text('display_name'),
    locale: localeEnum('locale').notNull().default('ru'),
    role: roleEnum('role').notNull().default('listener'),
    status: userStatusEnum('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
    /** Согласие на обработку персональных данных: какая редакция текста и когда (ADR 0030). */
    consentVersion: varchar('consent_version', { length: 20 }),
    consentAt: tstz('consent_at'),
  },
  (t) => [
    check('users_role_not_guest', sql`${t.role} <> 'guest'`),
    check('users_consent', sql`(${t.consentVersion} IS NULL) = (${t.consentAt} IS NULL)`),
  ],
);

/**
 * Способы входа. Один аккаунт может иметь несколько способов.
 * email: subject = нормализованный email, password_hash (Argon2id).
 * vk/yandex: subject = внешний ID, email — подтверждённый провайдером.
 */
export const authIdentities = pgTable(
  'auth_identities',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: authProviderEnum('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    emailVerifiedAt: tstz('email_verified_at'),
    passwordHash: text('password_hash'),
    createdAt: createdAt(),
    lastUsedAt: tstz('last_used_at'),
  },
  (t) => [
    uniqueIndex('auth_identities_provider_subject_uq').on(t.provider, t.subject),
    uniqueIndex('auth_identities_user_provider_uq').on(t.userId, t.provider),
    check(
      'auth_identities_password_only_email',
      sql`(${t.provider} = 'email') = (${t.passwordHash} IS NOT NULL)`,
    ),
  ],
);

/** Одноразовые токены писем. В БД только SHA-256 токена. */
export const emailTokens = pgTable(
  'email_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: emailTokenPurposeEnum('purpose').notNull(),
    tokenHash: text('token_hash').notNull(),
    /**
     * Пароль той регистрации, из письма которой открыта ссылка (Argon2id). Он
     * начинает действовать только после подтверждения: чужой пароль, заданный
     * раньше на тот же адрес, силы не имеет.
     */
    passwordHash: text('password_hash'),
    /**
     * Код из того же письма (ADR 0033). Он годится только вместе с билетом из cookie
     * браузера, где регистрировались: код из чужого письма к нему не подойдёт.
     */
    ticketHash: text('ticket_hash'),
    codeHash: text('code_hash'),
    codeExpiresAt: tstz('code_expires_at'),
    codeAttempts: smallint('code_attempts').notNull().default(0),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('email_tokens_hash_uq').on(t.tokenHash),
    index('email_tokens_user_idx').on(t.userId),
    index('email_tokens_ticket_idx').on(t.ticketHash),
    check(
      'email_tokens_code',
      sql`${t.codeHash} IS NULL OR (${t.purpose} = 'verify' AND ${t.ticketHash} IS NOT NULL AND ${t.codeExpiresAt} IS NOT NULL AND ${t.passwordHash} IS NOT NULL)`,
    ),
  ],
);

/** Сессии. id — SHA-256 токена из cookie, сам токен не хранится. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: tstz('expires_at').notNull(),
    lastSeenAt: tstz('last_seen_at').notNull().defaultNow(),
    mfaVerifiedAt: tstz('mfa_verified_at'),
    /** «Chrome, Windows» — чтобы человек узнал своё устройство в списке. У старых сеансов пусто. */
    label: varchar('label', { length: 100 }),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)],
);

/**
 * Устройства, на которых команда попросила не спрашивать код 30 дней.
 * id — SHA-256 токена из cookie; пароль всё равно нужен при каждом входе.
 */
export const trustedDevices = pgTable(
  'trusted_devices',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** «Chrome, Windows» — чтобы человек узнал устройство в списке. */
    label: varchar('label', { length: 100 }).notNull(),
    createdAt: createdAt(),
    lastUsedAt: tstz('last_used_at').notNull().defaultNow(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [index('trusted_devices_user_idx').on(t.userId)],
);

/** TOTP команды. Секрет зашифрован ключом вне БД, коды восстановления — хэши. */
export const staffMfa = pgTable('staff_mfa', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  totpSecretEnc: text('totp_secret_enc').notNull(),
  enabledAt: tstz('enabled_at'),
  recoveryCodeHashes: text('recovery_code_hashes')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  lastUsedStep: bigint('last_used_step', { mode: 'number' }),
});

export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  autoplayNext: boolean('autoplay_next').notNull().default(true),
  nextEpisodeCountdown: boolean('next_episode_countdown').notNull().default(true),
  updatedAt: updatedAt(),
});

/** Telegram привязывается только для уведомлений, это не способ входа. */
export const telegramLinks = pgTable('telegram_links', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).notNull().unique(),
  linkedAt: createdAt(),
});

/** Одноразовый nonce для t.me/<bot>?start=<nonce>, живёт 10 минут. */
export const telegramLinkNonces = pgTable('telegram_link_nonces', {
  nonceHash: text('nonce_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
});

/** Счётчики неудачных входов для защиты от подбора (по аккаунту и по IP-хэшу). */
export const authThrottle = pgTable(
  'auth_throttle',
  {
    scope: text('scope').notNull(), // 'account' | 'ip' | 'mail'
    key: text('key').notNull(), // user_id, HMAC(ip) или HMAC(email)
    failures: bigint('failures', { mode: 'number' }).notNull().default(0),
    windowStartedAt: tstz('window_started_at').notNull().defaultNow(),
    lockedUntil: tstz('locked_until'),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] })],
);
