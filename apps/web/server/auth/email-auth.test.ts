import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { CONSENT_VERSION } from '@/lib/privacy';
import { startTestDb } from '../../test/db';
import type { MailMessage } from '../mail/mailer';
import { createEmailAuth, type EmailAuth } from './email-auth';
import { endOtherSessions, listSessions, validateSession } from './session';
import { RegisterInput } from './validation';

let db: Database;
let stop: () => Promise<void>;
let auth: EmailAuth;
let clock: Date;
let captchaOk: boolean;
let open = true;
const outbox: MailMessage[] = [];

const client = { ip: '203.0.113.7' };
const PASSWORD = 'Салам-алейкум-2026';
const INVALID = { ok: false, error: 'invalid_token' };

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  auth = createEmailAuth({
    db,
    mailer: { send: async (m) => void outbox.push(m) },
    appUrl: 'https://example.test',
    secret: 'x'.repeat(32),
    brand: async () => ({ locale: 'ru', name: 'Проба', greeting: 'Мир вам!' }),
    verifyCaptcha: async (token) => captchaOk || token === 'solved',
    registrationOpen: async () => open,
    now: () => clock,
  });
});
afterAll(async () => stop?.());
beforeEach(async () => {
  outbox.length = 0;
  clock = new Date('2026-12-20T10:00:00Z');
  captchaOk = false;
  await db.execute(sql`TRUNCATE auth_throttle, sessions, email_tokens, auth_identities CASCADE`);
});

/** Регистрация с пройденной проверкой «не робот»: она нужна всегда. */
const register: EmailAuth['register'] = (input, from) =>
  auth.register({ captchaToken: 'solved', ...input }, from);

/** Код из последнего письма. */
function lastCode(): string {
  const code = /подтверждения: (\d{6})/.exec(outbox.at(-1)?.text ?? '')?.[1];
  if (!code) throw new Error('no code in mail');
  return code;
}

/** Достаёт токен из последнего письма (ссылка вида …#<token>). */
function lastToken(): string {
  const text = outbox.at(-1)?.text ?? '';
  const token = /#([A-Za-z0-9_-]{43})/.exec(text)?.[1];
  if (!token) throw new Error(`no token in mail: ${text}`);
  return token;
}

async function registerAndVerify(email: string): Promise<void> {
  expect(await register({ email, password: PASSWORD, locale: 'ru' }, client)).toEqual({
    ok: true,
  });
  expect(await auth.verifyEmail(lastToken(), PASSWORD)).toMatchObject({ ok: true });
}

describe('регистрация', () => {
  it('без оператора персональных данных закрыта: ни аккаунта, ни письма', async () => {
    open = false;
    try {
      expect(
        await register({ email: 'early@example.ru', password: PASSWORD, locale: 'ru' }, client),
      ).toEqual({ ok: false, error: 'registration_closed' });
      expect(outbox).toHaveLength(0);
      expect(await db.$count(schema.authIdentities)).toBe(0);
    } finally {
      open = true;
    }
  });

  it('записывает, на какую редакцию согласия согласились и когда', async () => {
    await register({ email: 'agree@example.ru', password: PASSWORD, locale: 'ru' }, client);
    const [row] = await db
      .select({ version: schema.users.consentVersion, at: schema.users.consentAt })
      .from(schema.users)
      .innerJoin(schema.authIdentities, eq(schema.authIdentities.userId, schema.users.id))
      .where(eq(schema.authIdentities.subject, 'agree@example.ru'));
    expect(row).toEqual({ version: CONSENT_VERSION, at: clock });
  });

  it('API не принимает регистрацию без отметки о согласии', () => {
    const input = { email: 'a@example.ru', password: PASSWORD };
    expect(RegisterInput.safeParse(input).success).toBe(false);
    expect(RegisterInput.safeParse({ ...input, consent: false }).success).toBe(false);
    expect(RegisterInput.safeParse({ ...input, consent: true }).success).toBe(true);
  });

  it('создаёт аккаунт, шлёт письмо со ссылкой; токен одноразовый', async () => {
    await register({ email: 'new@example.ru', password: PASSWORD, locale: 'ru' }, client);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe('new@example.ru');
    expect(outbox[0]!.text).toMatch(/^Мир вам![\s\S]*— «Проба»/);
    const token = lastToken();
    const confirmed = await auth.verifyEmail(token, PASSWORD);
    if (!confirmed.ok) throw new Error('verify failed');
    expect((await validateSession(db, confirmed.token, clock))?.role).toBe('listener');
    expect(await auth.verifyEmail(token, PASSWORD)).toEqual(INVALID);

    const [identity] = await db
      .select()
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.subject, 'new@example.ru'));
    expect(identity!.emailVerifiedAt).not.toBeNull();
    expect(identity!.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('в БД хранится только хэш токена', async () => {
    await register({ email: 'hash@example.ru', password: PASSWORD, locale: 'ru' }, client);
    const token = lastToken();
    const rows = await db.select().from(schema.emailTokens);
    expect(rows.some((r) => r.tokenHash === token)).toBe(false);
  });

  it('ссылка подтверждения истекает через 24 часа', async () => {
    await register({ email: 'late@example.ru', password: PASSWORD, locale: 'ru' }, client);
    clock = new Date(clock.getTime() + 24 * 3_600_000 + 1000);
    expect(await auth.verifyEmail(lastToken(), PASSWORD)).toEqual(INVALID);
  });

  it('ответ одинаковый для занятого email, владельцу уходит письмо «вы уже зарегистрированы»', async () => {
    await registerAndVerify('taken@example.ru');
    outbox.length = 0;
    const result = await register(
      { email: 'taken@example.ru', password: 'Другой-пароль-123', locale: 'ru' },
      client,
    );
    expect(result).toEqual({ ok: true });
    expect(outbox[0]!.subject).toBe('Вы уже зарегистрированы');
    const identities = await db
      .select()
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.subject, 'taken@example.ru'));
    expect(identities).toHaveLength(1);
  });

  it('одновременная регистрация на одну почту: один аккаунт, ошибок нет', async () => {
    const before = await db.$count(schema.users);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        register({ email: 'race@example.ru', password: PASSWORD, locale: 'ru' }, client),
      ),
    );
    expect(results).toEqual(Array(5).fill({ ok: true }));
    expect(await db.$count(schema.users)).toBe(before + 1);
    expect(outbox.length).toBeGreaterThan(0);
  });

  it('отклоняет короткий и утёкший пароль', async () => {
    expect(
      await register({ email: 'a@example.ru', password: 'short', locale: 'ru' }, client),
    ).toEqual({
      ok: false,
      error: 'too_short',
    });
    expect(
      await register({ email: 'a@example.ru', password: '1234567890', locale: 'ru' }, client),
    ).toEqual({
      ok: false,
      error: 'common',
    });
  });

  it('не больше 5 писем в час на адрес', async () => {
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await register(
            { email: 'spam@example.ru', password: PASSWORD, locale: 'ru' },
            { ip: `198.51.100.${i}` },
          )
        ).ok,
      ).toBe(true);
    }
    expect(
      await register(
        { email: 'spam@example.ru', password: PASSWORD, locale: 'ru' },
        { ip: '198.51.100.99' },
      ),
    ).toEqual({
      ok: false,
      error: 'rate_limited',
    });
    clock = new Date(clock.getTime() + 3_600_001);
    expect(
      (await register({ email: 'spam@example.ru', password: PASSWORD, locale: 'ru' }, client)).ok,
    ).toBe(true);
  });
});

describe('одновременные запросы', () => {
  const many = <T>(n: number, run: (i: number) => Promise<T>) =>
    Promise.all(Array.from({ length: n }, (_, i) => run(i)));

  it('из 40 одновременных неверных паролей проверяются 5, владельцу уходит одно письмо', async () => {
    await registerAndVerify('race@example.ru');
    captchaOk = true;
    outbox.length = 0;
    const results = await many(40, (i) =>
      auth.login({ email: 'race@example.ru', password: `wrong-${i}-password` }, client),
    );
    const count = (error: string) => results.filter((r) => !r.ok && r.error === error).length;
    expect(count('invalid_credentials')).toBe(5);
    expect(count('locked')).toBe(35);
    expect(outbox.map((m) => m.subject)).toEqual(['Вход временно заблокирован']);
  });

  it('без капчи одновременные запросы проверяют не больше трёх паролей', async () => {
    await registerAndVerify('race2@example.ru');
    const results = await many(20, (i) =>
      auth.login({ email: 'race2@example.ru', password: `wrong-${i}-password` }, client),
    );
    expect(results.filter((r) => !r.ok && r.error === 'invalid_credentials').length).toBeLessThan(
      4,
    );
  });

  it('верные входы счётчик сети не тратят', async () => {
    await registerAndVerify('home@example.ru');
    for (let i = 0; i < 12; i++) {
      expect((await auth.login({ email: 'home@example.ru', password: PASSWORD }, client)).ok).toBe(
        true,
      );
    }
  });

  it('из 20 одновременных регистраций на один адрес уходит не больше 5 писем', async () => {
    await many(20, () =>
      register({ email: 'flood@example.ru', password: PASSWORD, locale: 'ru' }, client).catch(
        () => null,
      ),
    );
    expect(outbox.length).toBeGreaterThan(0);
    expect(outbox.length).toBeLessThanOrEqual(5);
  });
});

describe('возврат после письма', () => {
  it('ссылка подтверждения и сброса помнит, откуда пришёл человек', async () => {
    const next = '/l/urok-1?t=401';
    await register({ email: 'back@example.ru', password: PASSWORD, locale: 'ru', next }, client);
    expect(outbox.at(-1)!.text).toContain('/auth/verify?next=%2Fl%2Furok-1%3Ft%3D401#');
    await auth.verifyEmail(lastToken(), PASSWORD);
    await auth.requestPasswordReset('back@example.ru', client, next);
    expect(outbox.at(-1)!.text).toContain('/auth/reset?next=%2Fl%2Furok-1%3Ft%3D401#');
  });
});

describe('почта ещё не подтверждена', () => {
  const OWN = 'Пароль-владельца-77';
  const login = (password: string, email = 'victim@example.ru') =>
    auth.login({ email, password }, client);

  it('войти нельзя, пока не открыта ссылка из письма', async () => {
    await register({ email: 'victim@example.ru', password: PASSWORD, locale: 'ru' }, client);
    expect(await login(PASSWORD)).toEqual({ ok: false, error: 'email_not_verified' });
    expect(await db.select().from(schema.sessions)).toHaveLength(0);
    // неверный пароль про подтверждение не рассказывает
    expect(await login('wrong-password!')).toEqual({ ok: false, error: 'invalid_credentials' });
    await auth.verifyEmail(lastToken(), PASSWORD);
    expect((await login(PASSWORD)).ok).toBe(true);
  });

  it('чужая ранняя регистрация не оставляет чужой пароль', async () => {
    const email = 'victim@example.ru';
    await register({ email, password: PASSWORD, locale: 'ru' }, client); // посторонний
    const strangerLink = lastToken();
    await register({ email, password: OWN, locale: 'ru' }, client); // владелец
    expect(await auth.verifyEmail(lastToken(), OWN)).toMatchObject({ ok: true });
    expect((await login(OWN)).ok).toBe(true);
    expect(await login(PASSWORD)).toEqual({ ok: false, error: 'invalid_credentials' });
    // письмо прежней регистрации погасло и пароль не вернёт
    expect(await auth.verifyEmail(strangerLink, PASSWORD)).toEqual(INVALID);
    expect((await login(OWN)).ok).toBe(true);
  });

  it('посторонний, который зарегистрировался после владельца, его пароль не сменит', async () => {
    const email = 'victim@example.ru';
    await register({ email, password: OWN, locale: 'ru' }, client);
    const ownLink = lastToken();
    await register({ email, password: PASSWORD, locale: 'ru' }, client);
    const strangerLink = lastToken();
    // открыто не то письмо: пароль владельца к нему не подходит, и ничего не закрепилось
    expect(await auth.verifyEmail(strangerLink, OWN)).toEqual({
      ok: false,
      error: 'wrong_password',
    });
    expect((await login(PASSWORD)).ok).toBe(false);
    expect(await auth.verifyEmail(ownLink, OWN)).toMatchObject({ ok: true });
    expect((await login(OWN)).ok).toBe(true);
    expect((await login(PASSWORD)).ok).toBe(false);
  });

  it('вход команды регистрацией с сайта не перехватить', async () => {
    const email = 'lecturer@example.ru';
    await register({ email, password: OWN, locale: 'ru' }, client);
    await db.update(schema.users).set({ role: 'teacher' });
    outbox.length = 0;
    await register({ email, password: PASSWORD, locale: 'ru' }, client);
    expect(outbox.map((m) => m.subject)).toEqual(['Вы уже зарегистрированы']);
    await db.update(schema.users).set({ role: 'listener' });
    expect((await login(PASSWORD, email)).ok).toBe(false);
  });
});

describe('вход', () => {
  it('успешный вход создаёт сессию; в БД только хэш токена', async () => {
    await registerAndVerify('login@example.ru');
    const result = await auth.login({ email: 'login@example.ru', password: PASSWORD }, client);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const session = await validateSession(db, result.token, clock);
    expect(session?.role).toBe('listener');
    const rows = await db.select().from(schema.sessions);
    expect(rows.some((r) => r.id === result.token)).toBe(false);
  });

  it('неверный пароль и несуществующий email дают одинаковую ошибку', async () => {
    await registerAndVerify('same@example.ru');
    expect(
      await auth.login({ email: 'same@example.ru', password: 'wrong-password!' }, client),
    ).toEqual({
      ok: false,
      error: 'invalid_credentials',
    });
    expect(
      await auth.login({ email: 'ghost@example.ru', password: 'wrong-password!' }, client),
    ).toEqual({
      ok: false,
      error: 'invalid_credentials',
    });
  });

  it('после 3 неудач нужна капча, после 5 — пауза 15 минут и письмо владельцу', async () => {
    await registerAndVerify('brute@example.ru');
    outbox.length = 0;
    for (let i = 0; i < 3; i++) {
      await auth.login({ email: 'brute@example.ru', password: `wrong-${i}-password` }, client);
    }
    expect(await auth.login({ email: 'brute@example.ru', password: PASSWORD }, client)).toEqual({
      ok: false,
      error: 'captcha_required',
    });
    captchaOk = true;
    await auth.login({ email: 'brute@example.ru', password: 'wrong-3-password' }, client);
    await auth.login({ email: 'brute@example.ru', password: 'wrong-4-password' }, client);
    expect(outbox.map((m) => m.subject)).toEqual(['Вход временно заблокирован']);

    const locked = await auth.login({ email: 'brute@example.ru', password: PASSWORD }, client);
    expect(locked).toMatchObject({ ok: false, error: 'locked' });
    if (!locked.ok && locked.error === 'locked') expect(locked.retryAfterSec).toBe(900);

    clock = new Date(clock.getTime() + 15 * 60_000 + 1000);
    expect((await auth.login({ email: 'brute@example.ru', password: PASSWORD }, client)).ok).toBe(
      true,
    );
  });

  it('ссылка из письма снимает паузу, один раз и без смены пароля', async () => {
    await registerAndVerify('paused@example.ru');
    captchaOk = true;
    const login = (password: string) =>
      auth.login({ email: 'paused@example.ru', password }, client);
    for (let i = 0; i < 5; i++) await login(`wrong-${i}-password`);
    expect(await login(PASSWORD)).toMatchObject({ error: 'locked' });
    const token = lastToken();
    expect(await auth.unlock(token)).toBe(true);
    expect(await auth.unlock(token)).toBe(false);
    expect((await login(PASSWORD)).ok).toBe(true);
    // ссылка снимает паузу, но не подтверждает почту и не сбрасывает пароль
    for (let i = 0; i < 5; i++) await login(`wrong-${i}-password`);
    expect(await auth.verifyEmail(lastToken(), PASSWORD)).toEqual(INVALID);
    expect(await auth.resetPassword(lastToken(), 'Другой-пароль-123', client)).toMatchObject({
      ok: false,
    });
  });

  it('из одной сети могут зарегистрироваться 30 человек в час, 31-й ждёт', async () => {
    const reg = (i: number) =>
      auth.requestPasswordReset(`wifi-${i}@example.ru`, { ip: '198.51.100.200' });
    for (let i = 0; i < 30; i++) expect((await reg(i)).ok, String(i)).toBe(true);
    expect(await reg(30)).toEqual({ ok: false, error: 'rate_limited' });
  });

  it('пароль не попадает в журнал действий', async () => {
    await registerAndVerify('audit@example.ru');
    await auth.login({ email: 'audit@example.ru', password: 'wrong-password-x' }, client);
    await auth.login({ email: 'audit@example.ru', password: PASSWORD }, client);
    const rows = await db.select().from(schema.auditLog);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain('wrong-password-x');
    expect(dump).not.toContain('audit@example.ru');
    expect(dump).not.toContain(client.ip);
  });
});

describe('сброс пароля', () => {
  it('вход со старым паролем, начатый во время сброса, сеанса не оставляет', async () => {
    await registerAndVerify('race@example.ru');
    for (let i = 0; i < 4; i++) {
      await db.execute(sql`TRUNCATE auth_throttle`);
      const [old, fresh] = [
        i === 0 ? PASSWORD : `Пароль-номер-${i}-длинный`,
        `Пароль-номер-${i + 1}-длинный`,
      ];
      await auth.requestPasswordReset('race@example.ru', client);
      const token = lastToken();
      const login = () => auth.login({ email: 'race@example.ru', password: old }, client);
      const [, , reset] = await Promise.all([
        login(),
        login(),
        auth.resetPassword(token, fresh, client),
      ]);
      expect(reset).toEqual({ ok: true });
      const alive = await db.select({ id: schema.sessions.id }).from(schema.sessions);
      expect(alive).toEqual([]);
    }
  });

  it('ответ одинаковый для неизвестного email, письмо не уходит', async () => {
    expect(await auth.requestPasswordReset('nobody@example.ru', client)).toEqual({ ok: true });
    expect(outbox).toHaveLength(0);
  });

  it('меняет пароль, завершает все сессии, токен одноразовый и живёт 1 час', async () => {
    await registerAndVerify('reset@example.ru');
    const login = await auth.login({ email: 'reset@example.ru', password: PASSWORD }, client);
    if (!login.ok) throw new Error('login failed');

    await auth.requestPasswordReset('reset@example.ru', client);
    const token = lastToken();
    const NEW = 'Новый-надёжный-пароль-7';
    expect(await auth.resetPassword(token, NEW, client)).toEqual({ ok: true });
    expect(await auth.resetPassword(token, NEW, client)).toEqual({
      ok: false,
      error: 'invalid_token',
    });
    expect(await validateSession(db, login.token, clock)).toBeNull();
    expect((await auth.login({ email: 'reset@example.ru', password: PASSWORD }, client)).ok).toBe(
      false,
    );
    expect((await auth.login({ email: 'reset@example.ru', password: NEW }, client)).ok).toBe(true);

    await auth.requestPasswordReset('reset@example.ru', client);
    clock = new Date(clock.getTime() + 3_600_001);
    expect(await auth.resetPassword(lastToken(), 'Ещё-один-пароль-99', client)).toEqual({
      ok: false,
      error: 'invalid_token',
    });
  });
});

describe('код из письма', () => {
  const email = 'code@example.ru';
  const REJECTED = { ok: false, error: 'code_rejected' };
  const ticket = 'T'.repeat(43);
  const start = (over: object = {}) =>
    register({ email, password: PASSWORD, locale: 'ru', ticket, ...over }, client);
  const verify = (code: string, over: object = {}) =>
    auth.verifyCode({ ticket, email, code, ...over }, 'Chrome, Android');
  const other = (code: string, by = 1) => String((Number(code) + by) % 1_000_000).padStart(6, '0');

  it('подтверждает почту и входит без второго ввода пароля; код одноразовый', async () => {
    await start();
    const code = lastCode();
    const link = lastToken();
    const done = await verify(code);
    if (!done.ok) throw new Error('code rejected');
    const session = await validateSession(db, done.token, clock);
    expect(session?.role).toBe('listener');
    expect((await listSessions(db, session!, clock))[0]?.label).toBe('Chrome, Android');
    expect((await auth.login({ email, password: PASSWORD }, client)).ok).toBe(true);
    expect(await verify(code)).toEqual(REJECTED);
    expect(await auth.verifyEmail(link, PASSWORD)).toEqual(INVALID);
  });

  it('в базе нет ни кода, ни билета', async () => {
    await start();
    const [row] = await db.select().from(schema.emailTokens);
    expect(JSON.stringify(row)).not.toContain(ticket);
    expect(row!.codeHash).not.toContain(lastCode());
  });

  it('код из письма чужой регистрации на тот же адрес не подходит', async () => {
    await start({ password: 'Пароль-чужого-99', ticket: 'S'.repeat(43) });
    const strangers = lastCode();
    await start();
    const mine = lastCode();
    if (strangers !== mine) expect(await verify(strangers)).toEqual(REJECTED);
    expect((await verify(mine)).ok).toBe(true);
    expect((await auth.login({ email, password: 'Пароль-чужого-99' }, client)).ok).toBe(false);
  });

  it('после пяти неверных попыток не годится и верный; одновременные тоже считаются', async () => {
    await start();
    const code = lastCode();
    await Promise.all(Array.from({ length: 12 }, (_, i) => verify(other(code, i + 1))));
    expect(await verify(code)).toEqual(REJECTED);
    // ссылка из того же письма остаётся запасным путём
    expect((await auth.verifyEmail(lastToken(), PASSWORD)).ok).toBe(true);
  });

  it('живёт 15 минут, а ссылка — сутки', async () => {
    await start();
    clock = new Date(clock.getTime() + 15 * 60_000 + 1000);
    expect(await verify(lastCode())).toEqual(REJECTED);
    expect((await auth.verifyEmail(lastToken(), PASSWORD)).ok).toBe(true);
  });

  it('«прислать ещё раз»: новый код действует, прежний гаснет', async () => {
    await start({ next: '/l/urok-1' });
    const old = lastCode();
    expect(await auth.resendCode({ ticket, email, next: '/l/urok-1' }, client)).toEqual({
      ok: true,
    });
    expect(outbox).toHaveLength(2);
    expect(outbox[1]!.text).toContain('next=%2Fl%2Furok-1#');
    if (old !== lastCode()) expect(await verify(old)).toEqual(REJECTED);
    expect((await verify(lastCode())).ok).toBe(true);
  });

  it('чужим билетом письма не вызвать, лимит писем общий', async () => {
    await start();
    await auth.resendCode({ ticket: 'X'.repeat(43), email }, client);
    expect(outbox).toHaveLength(1);
    for (let i = 0; i < 3; i++) await auth.resendCode({ ticket, email }, client);
    expect(await auth.resendCode({ ticket, email }, client)).toEqual({
      ok: false,
      error: 'rate_limited',
    });
  });

  it('новыми письмами перебор не продлить: не больше 20 неверных кодов за сутки', async () => {
    for (let letter = 0; letter < 5; letter++) {
      await start();
      for (let i = 0; i < 5; i++) await verify(other(lastCode(), i + 1));
    }
    clock = new Date(clock.getTime() + 3_600_001);
    await start();
    expect(await verify(lastCode())).toEqual(REJECTED);
  });

  it('занятый адрес отвечает так же, как свободный', async () => {
    await registerAndVerify(email);
    outbox.length = 0;
    expect(await start({ password: 'Другой-пароль-123' })).toEqual({ ok: true });
    expect(outbox[0]!.subject).toBe('Вы уже зарегистрированы');
    expect(await verify('123456')).toEqual(REJECTED);
    expect(await auth.resendCode({ ticket, email }, client)).toEqual({ ok: true });
  });

  it('вход с неподтверждённой почтой присылает код новому браузеру, но только с верным паролем', async () => {
    await start();
    const fresh = 'N'.repeat(43);
    expect(
      await auth.resumeSignup({ ticket: fresh, email, password: 'wrong-password!' }, client),
    ).toEqual({ ok: false, error: 'email_not_verified' });
    expect(outbox).toHaveLength(1);
    expect(await auth.resumeSignup({ ticket: fresh, email, password: PASSWORD }, client)).toEqual({
      ok: true,
    });
    expect((await verify(lastCode(), { ticket: fresh })).ok).toBe(true);
  });

  it('без проверки «не робот» ни аккаунта, ни письма', async () => {
    expect(await start({ captchaToken: undefined })).toEqual({
      ok: false,
      error: 'captcha_required',
    });
    expect(outbox).toHaveLength(0);
    expect(await db.$count(schema.authIdentities)).toBe(0);
  });
});

describe('пароль и устройства', () => {
  const email = 'owner@example.ru';
  const NEW = 'Новый-пароль-2027';
  async function signIn(device: string, password = PASSWORD) {
    const r = await auth.login({ email, password }, { ...client, device });
    if (!r.ok) throw new Error(r.error);
    return (await validateSession(db, r.token, clock))!;
  }

  it('смена пароля: остаётся только этот сеанс, владельцу уходит письмо', async () => {
    await registerAndVerify(email);
    await signIn('Firefox, Windows');
    const here = await signIn('Chrome, Android');
    await auth.requestPasswordReset(email, client);
    const resetLink = lastToken();
    const before = await auth.deviceTag(here.userId);
    outbox.length = 0;
    expect(await auth.changePassword(here, { current: PASSWORD, password: NEW }, client)).toEqual({
      ok: true,
    });
    expect((await listSessions(db, here, clock)).map((s) => s.label)).toEqual(['Chrome, Android']);
    expect(outbox.map((m) => m.subject)).toEqual(['Пароль изменён']);
    expect((await auth.login({ email, password: PASSWORD }, client)).ok).toBe(false);
    expect((await auth.login({ email, password: NEW }, client)).ok).toBe(true);
    expect(await auth.resetPassword(resetLink, 'Ещё-один-пароль-1', client)).toEqual(INVALID);
    // другие устройства снова считаются незнакомыми
    expect(await auth.deviceTag(here.userId)).not.toBe(before);
  });

  it('неверный нынешний пароль не подобрать: те же паузы, что при входе', async () => {
    await registerAndVerify(email);
    const here = await signIn('Chrome, Android');
    const change = (current: string, password = NEW) =>
      auth.changePassword(here, { current, password }, client);
    expect(await change(PASSWORD, 'short')).toEqual({ ok: false, error: 'too_short' });
    for (let i = 0; i < 5; i++) {
      expect(await change(`wrong-${i}-password`)).toEqual({ ok: false, error: 'wrong_password' });
    }
    expect(await change(PASSWORD)).toMatchObject({ ok: false, error: 'locked' });
  });

  it('письмо о входе с нового устройства: что и когда, без сетевого адреса', async () => {
    await registerAndVerify(email);
    const here = await signIn('Chrome, Android');
    outbox.length = 0;
    await auth.notifyNewDevice(here.userId, 'Firefox, Windows');
    expect(outbox[0]!.subject).toBe('Вход с нового устройства');
    expect(outbox[0]!.text).toContain('Firefox, Windows');
    expect(outbox[0]!.text).not.toContain(client.ip);
  });

  it('выйти можно на своём другом устройстве, но не на чужом и не на этом', async () => {
    await registerAndVerify(email);
    const old = await signIn('Firefox, Windows');
    const here = await signIn('Chrome, Android');
    const stranger = { userId: '00000000-0000-7000-8000-000000000000', sessionId: 'x' };
    expect(await endOtherSessions(db, stranger, old.sessionId)).toBe(0);
    expect(await endOtherSessions(db, here, here.sessionId)).toBe(0);
    expect(await endOtherSessions(db, here, old.sessionId)).toBe(1);
    await signIn('Safari, iPhone');
    expect(await endOtherSessions(db, here, null)).toBeGreaterThanOrEqual(1);
    const left = await listSessions(db, here, clock);
    expect(left).toMatchObject([{ id: here.sessionId, current: true }]);
  });
});
