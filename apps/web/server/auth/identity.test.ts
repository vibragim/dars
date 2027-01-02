import { eq, sql } from 'drizzle-orm';
import type { TOTP } from 'otpauth';
import { URI } from 'otpauth';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../../test/db';
import { createMfa, resetMfa, type Mfa } from './mfa';
import { createOAuth, OAuthError, openState, pkceChallenge, type OAuth } from './oauth';
import { createSession, validateSession } from './session';
import { createTrustedDevices } from './trusted-devices';
import { sha256 } from '../crypto';
import { createTelegramLink } from './telegram-link';

const SECRET = 'y'.repeat(32);
let db: Database;
let stop: () => Promise<void>;
let clock: Date;
const now = () => clock;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
});
afterAll(async () => stop?.());
beforeEach(() => {
  clock = new Date('2026-12-20T10:00:00Z');
});

async function newUser(role: 'teacher' | 'admin' | 'listener' = 'listener') {
  const [user] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  const session = await createSession(db, user!.id, clock);
  const s = await validateSession(db, session.token, clock);
  return { userId: user!.id, sessionId: s!.sessionId, token: session.token, role };
}

describe('TOTP для команды', () => {
  let mfa: Mfa;
  beforeAll(() => {
    mfa = createMfa({ db, secret: SECRET, issuer: async () => 'Имя: сайт', now });
  });
  beforeEach(async () => db.execute(sql`TRUNCATE auth_throttle`));

  async function setup(role: 'teacher' | 'admin' = 'teacher') {
    const user = await newUser(role);
    const started = await mfa.beginSetup(user);
    if (!('otpauthUri' in started)) throw new Error('setup failed');
    const totp = URI.parse(started.otpauthUri) as TOTP;
    expect(totp.issuer).toBe('Имя  сайт');
    return { user, totp, code: () => totp.generate({ timestamp: clock.getTime() }) };
  }

  it('слушателю TOTP не настраивается', async () => {
    expect(await mfa.beginSetup(await newUser('listener'))).toEqual({ error: 'not_staff' });
  });

  it('до ввода кода сессия преподавателя не даёт прав команды', async () => {
    const { user } = await setup();
    expect((await validateSession(db, user.token, clock))?.mfaSatisfied).toBe(false);
  });

  it('включение по первому коду выдаёт 10 одноразовых кодов восстановления и отмечает сессию', async () => {
    const { user, code } = await setup();
    const result = await mfa.enable(user, code());
    if (!('recoveryCodes' in result)) throw new Error('enable failed');
    expect(result.recoveryCodes).toHaveLength(10);
    expect((await validateSession(db, user.token, clock))?.mfaSatisfied).toBe(true);
    const [row] = await db
      .select()
      .from(schema.staffMfa)
      .where(eq(schema.staffMfa.userId, user.userId));
    expect(row!.totpSecretEnc.startsWith('v1.')).toBe(true);
    expect(row!.recoveryCodeHashes).not.toContain(result.recoveryCodes[0]);
  });

  it('ответ на включение не дошёл: повтор говорит «уже включено», новые коды — по свежему коду', async () => {
    const { user, code } = await setup();
    const first = await mfa.enable(user, code());
    if (!('recoveryCodes' in first)) throw new Error('enable failed');
    expect(await mfa.enable(user, code())).toEqual({ error: 'already_enabled' });
    // одного сеанса мало: нужен код из приложения, и не тот же самый
    expect(await mfa.renewRecoveryCodes(user, code())).toEqual({ error: 'invalid_code' });
    clock = new Date(clock.getTime() + 30_000);
    const renewed = await mfa.renewRecoveryCodes(user, code());
    if (!('recoveryCodes' in renewed)) throw new Error('renew failed');
    expect(renewed.recoveryCodes).toHaveLength(10);
    // прежние не работают, новые работают
    expect((await mfa.verify(user, { recoveryCode: first.recoveryCodes[0] })).ok).toBe(false);
    expect(await mfa.verify(user, { recoveryCode: renewed.recoveryCodes[0] })).toEqual({
      ok: true,
    });
  });

  it('новые коды без включённой защиты не выдаются', async () => {
    const { user, code } = await setup();
    expect(await mfa.renewRecoveryCodes(user, code())).toEqual({ error: 'not_enabled' });
  });

  it('две вкладки настройки: включается только ключ, от которого код; включённое не сбить', async () => {
    const { user, code } = await setup();
    const other = await mfa.beginSetup(user);
    if (!('otpauthUri' in other)) throw new Error('setup failed');
    // код первой вкладки — от прежнего ключа
    expect(await mfa.enable(user, code())).toEqual({ error: 'invalid_code' });
    const second = URI.parse(other.otpauthUri) as TOTP;
    const good = second.generate({ timestamp: clock.getTime() });
    const results = await Promise.all([mfa.enable(user, good), mfa.enable(user, good)]);
    expect(results.filter((r) => 'recoveryCodes' in r)).toHaveLength(1);
    expect(await mfa.beginSetup(user)).toEqual({ error: 'already_enabled' });
    // включение и новая настройка вместе: защита либо включена, либо ключ новый и выключен
    for (let i = 0; i < 5; i++) {
      const s = await setup();
      const [enabled] = await Promise.all([mfa.enable(s.user, s.code()), mfa.beginSetup(s.user)]);
      expect(await mfa.isEnabled(s.user.userId)).toBe('recoveryCodes' in enabled);
    }
  });

  it('сброс с сервера: защита снята, входы и запомненные устройства — тоже', async () => {
    const { user, code } = await setup();
    const email = `reset-${user.userId}@example.ru`;
    await db.insert(schema.authIdentities).values({
      userId: user.userId,
      provider: 'email',
      subject: email,
      email,
      emailVerifiedAt: clock,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
    });
    expect(await resetMfa(db, 'nobody@example.ru')).toBe('not_found');
    await mfa.enable(user, code());
    expect(await resetMfa(db, email)).toBe('ok');
    expect(await mfa.isEnabled(user.userId)).toBe(false);
    expect(await validateSession(db, user.token, clock)).toBeNull();
    expect(await resetMfa(db, email)).toBe('off');
  });

  it('код нельзя использовать повторно, неверный код отклоняется', async () => {
    const { user, code } = await setup();
    await mfa.enable(user, code());
    const second = await newUser('listener'); // другая сессия того же человека
    const session2 = { userId: user.userId, sessionId: second.sessionId };
    expect(await mfa.verify(session2, { code: code() })).toEqual({
      ok: false,
      error: 'invalid_code',
    });
    clock = new Date(clock.getTime() + 30_000);
    expect(await mfa.verify(session2, { code: code() })).toEqual({ ok: true });
    expect(await mfa.verify(session2, { code: '000000' })).toEqual({
      ok: false,
      error: 'invalid_code',
    });
  });

  it('один код восстановления в одновременных запросах проходит один раз', async () => {
    const { user, code } = await setup('admin');
    const result = await mfa.enable(user, code());
    if (!('recoveryCodes' in result)) throw new Error('enable failed');
    const [first, second, third] = result.recoveryCodes;
    const same = await Promise.all(
      Array.from({ length: 4 }, () => mfa.verify(user, { recoveryCode: first })),
    );
    expect(same.filter((r) => r.ok)).toHaveLength(1);
    // разные коды вместе: каждый погашен, ни один не воскресает
    await db.execute(sql`TRUNCATE auth_throttle`);
    const both = await Promise.all(
      [second, third].map((c) => mfa.verify(user, { recoveryCode: c })),
    );
    expect(both.every((r) => r.ok)).toBe(true);
    const [row] = await db
      .select()
      .from(schema.staffMfa)
      .where(eq(schema.staffMfa.userId, user.userId));
    expect(row!.recoveryCodeHashes).toHaveLength(7);
  });

  it('код восстановления срабатывает один раз', async () => {
    const { user, code } = await setup('admin');
    const result = await mfa.enable(user, code());
    if (!('recoveryCodes' in result)) throw new Error('enable failed');
    const rc = result.recoveryCodes[0]!;
    expect(await mfa.verify(user, { recoveryCode: rc })).toEqual({ ok: true });
    expect(await mfa.verify(user, { recoveryCode: rc })).toEqual({
      ok: false,
      error: 'invalid_code',
    });
  });

  it('код восстановления без похожих знаков; дефисы, пробелы и регистр не важны', async () => {
    const { user, code } = await setup();
    const result = await mfa.enable(user, code());
    if (!('recoveryCodes' in result)) throw new Error('enable failed');
    for (const c of result.recoveryCodes) {
      expect(c).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}(-[2-9A-HJKMNP-TV-Z]{4}){2}$/);
    }
    const typed = result.recoveryCodes[1]!.toLowerCase().replaceAll('-', ' ');
    expect(await mfa.verify(user, { recoveryCode: typed })).toEqual({ ok: true });
  });

  it('коды прежнего вида, уже записанные на бумаге, продолжают работать', async () => {
    const { user, code } = await setup();
    await mfa.enable(user, code());
    await db
      .update(schema.staffMfa)
      .set({ recoveryCodeHashes: [sha256('L-7ZvhXk6Z_u_g')] })
      .where(eq(schema.staffMfa.userId, user.userId));
    expect(await mfa.verify(user, { recoveryCode: ' L-7ZvhXk6Z_u_g ' })).toEqual({ ok: true });
  });

  it('в приложении видно почту, а не общее «team»', async () => {
    const user = await newUser('teacher');
    await db.insert(schema.authIdentities).values({
      userId: user.userId,
      provider: 'email',
      subject: 'ustaz@example.ru',
      email: 'ustaz@example.ru',
      passwordHash: 'x',
    });
    const started = await mfa.beginSetup(user);
    if (!('otpauthUri' in started)) throw new Error('setup failed');
    expect((URI.parse(started.otpauthUri) as TOTP).label).toBe('ustaz@example.ru');
  });

  describe('знакомое устройство', () => {
    const again = async (userId: string) => (await createSession(db, userId, clock)).token;
    const confirmed = async (token: string) =>
      (await validateSession(db, token, clock))?.mfaSatisfied;

    it('30 дней не спрашивает код, потом спрашивает; чужому человеку не помогает', async () => {
      const devices = createTrustedDevices({ db, now });
      const { userId } = await newUser('teacher');
      const other = await newUser('admin');
      const { token } = await devices.remember(userId, 'Chrome, Windows');
      expect(await db.select().from(schema.trustedDevices)).not.toContainEqual(
        expect.objectContaining({ id: token }),
      );
      const s = await again(userId);
      expect(await confirmed(s)).toBe(false);
      expect(await devices.confirm({ userId, sessionToken: s }, token)).toBe(true);
      expect(await confirmed(s)).toBe(true);

      const stranger = await again(other.userId);
      expect(await devices.confirm({ userId: other.userId, sessionToken: stranger }, token)).toBe(
        false,
      );
      expect(await confirmed(stranger)).toBe(false);

      clock = new Date(clock.getTime() + 30 * 24 * 3_600_000 + 1);
      const late = await again(userId);
      expect(await devices.confirm({ userId, sessionToken: late }, token)).toBe(false);
    });

    it('«спрашивать код везде» забывает все устройства', async () => {
      const devices = createTrustedDevices({ db, now });
      const { userId } = await newUser('teacher');
      const { token } = await devices.remember(userId, 'Safari, iPhone');
      expect(await devices.list(userId)).toEqual([{ label: 'Safari, iPhone', lastUsedAt: clock }]);
      const here = await again(userId);
      const elsewhere = await again(userId);
      const other = await newUser('admin');
      const stranger = await again(other.userId);
      for (const [id, s] of [
        [userId, here],
        [userId, elsewhere],
        [other.userId, stranger],
      ] as const) {
        const own = await devices.remember(id, 'Chrome, Windows');
        await devices.confirm({ userId: id, sessionToken: s }, own.token);
        expect(await confirmed(s)).toBe(true);
      }
      await devices.forgetAll(userId, (await validateSession(db, here, clock))!.sessionId);
      // открытый раньше сеанс на другом устройстве тоже просит код
      expect(await confirmed(here)).toBe(true);
      expect(await confirmed(elsewhere)).toBe(false);
      expect(await confirmed(stranger)).toBe(true);
      const s = await again(userId);
      expect(await devices.confirm({ userId, sessionToken: s }, token)).toBe(false);
      expect(await devices.confirm({ userId, sessionToken: s }, undefined)).toBe(false);
    });
  });

  it('после 5 неверных кодов — блокировка', async () => {
    const { user, code } = await setup();
    await mfa.enable(user, code());
    // одновременно: проверяются только пять, остальные упираются в паузу
    const burst = await Promise.all(
      Array.from({ length: 30 }, () => mfa.verify(user, { code: '111111' })),
    );
    expect(burst.filter((r) => !r.ok && r.error === 'invalid_code')).toHaveLength(5);
    clock = new Date(clock.getTime() + 30_000);
    expect(await mfa.verify(user, { code: code() })).toEqual({ ok: false, error: 'locked' });
  });
});

describe('привязка Telegram для уведомлений', () => {
  const tg = () => createTelegramLink({ db, botUsername: 'sample_bot', now });

  it('ссылка с одноразовым nonce, живёт 10 минут', async () => {
    const user = await newUser();
    const { url } = await tg().createLink(user.userId);
    expect(url).toMatch(/^https:\/\/t\.me\/sample_bot\?start=[A-Za-z0-9_-]{32}$/);
    const nonce = url.split('start=')[1]!;
    expect(await tg().consume(nonce, 1001)).toBe(true);
    expect(await tg().consume(nonce, 1001)).toBe(false);
    expect(await tg().isLinked(user.userId)).toBe(true);

    const late = await tg().createLink(user.userId);
    clock = new Date(clock.getTime() + 10 * 60_000 + 1);
    expect(await tg().consume(late.url.split('start=')[1]!, 1002)).toBe(false);
  });

  it('один Telegram — один аккаунт; /stop отвязывает', async () => {
    const a = await newUser();
    const b = await newUser();
    await tg().consume((await tg().createLink(a.userId)).url.split('start=')[1]!, 2002);
    await tg().consume((await tg().createLink(b.userId)).url.split('start=')[1]!, 2002);
    expect(await tg().isLinked(a.userId)).toBe(false);
    expect(await tg().isLinked(b.userId)).toBe(true);
    await tg().unlink({ telegramUserId: 2002 });
    expect(await tg().isLinked(b.userId)).toBe(false);
  });
});

describe('вход через VK ID и Яндекс ID', () => {
  const calls: Array<{ url: string; body?: string }> = [];
  let profile = {
    vk: { user_id: 777, email: 'Vk.User@mail.ru' },
    yandex: { id: 'ya-1', default_email: 'ya@yandex.ru' },
  };

  const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, ...(init?.body ? { body: String(init.body) } : {}) });
    if (url === 'https://id.vk.ru/oauth2/auth') return Response.json({ access_token: 'vk-at' });
    if (url === 'https://id.vk.ru/oauth2/user_info') return Response.json({ user: profile.vk });
    if (url === 'https://oauth.yandex.ru/token') return Response.json({ access_token: 'ya-at' });
    if (url.startsWith('https://login.yandex.ru/info')) return Response.json(profile.yandex);
    return new Response('not found', { status: 404 });
  };

  let oauth: OAuth;
  let open = true;
  beforeAll(() => {
    oauth = createOAuth({
      db,
      appUrl: 'https://lectures.example',
      secret: SECRET,
      registrationOpen: async () => open,
      clients: {
        vk: { clientId: 'vk-app' },
        yandex: { clientId: 'ya-app', clientSecret: 'ya-secret' },
      },
      fetch: fakeFetch,
      now,
    });
  });
  beforeEach(() => {
    calls.length = 0;
    profile = {
      vk: { user_id: 777, email: 'Vk.User@mail.ru' },
      yandex: { id: 'ya-1', default_email: 'ya@yandex.ru' },
    };
  });

  function begin(provider: 'vk' | 'yandex', intent: 'login' | 'link' = 'login', consent = true) {
    const { url, sealedState } = oauth.start(provider, intent, consent);
    const params = new URL(url).searchParams;
    return { params, sealedState, state: params.get('state')! };
  }

  it('адрес авторизации: PKCE S256, state, redirect_uri только наш', () => {
    const { params, sealedState } = begin('vk');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('redirect_uri')).toBe('https://lectures.example/api/auth/oauth/vk/callback');
    const saved = openState(SECRET, sealedState, clock)!;
    expect(params.get('code_challenge')).toBe(pkceChallenge(saved.verifier));
    expect(saved.verifier.length).toBeGreaterThanOrEqual(43);
  });

  it('новый аккаунт — только с согласием и при открытой регистрации; прежний входит всегда', async () => {
    profile.vk = { user_id: 4242, email: 'consent@mail.ru' };
    const finish = (flow: ReturnType<typeof begin>) =>
      oauth.finish({
        provider: 'vk',
        sealedState: flow.sealedState,
        query: { code: 'c', state: flow.state, device_id: 'd' },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      });
    const users = await db.$count(schema.users);
    await expect(finish(begin('vk', 'login', false))).rejects.toThrow('consent_required');
    open = false;
    try {
      await expect(finish(begin('vk'))).rejects.toThrow('registration_closed');
      expect(await db.$count(schema.users)).toBe(users);
      open = true;
      expect((await finish(begin('vk'))).kind).toBe('signed_in');
      open = false;
      expect((await finish(begin('vk', 'login', false))).kind).toBe('signed_in');
    } finally {
      open = true;
    }
    const agreed = await db.$count(schema.users, sql`${schema.users.consentAt} = ${clock}`);
    expect(agreed).toBe(1);
  });

  it('VK ID: новый пользователь, затем повторный вход в тот же аккаунт', async () => {
    const first = begin('vk');
    const r1 = await oauth.finish({
      provider: 'vk',
      sealedState: first.sealedState,
      query: { code: 'c1', state: first.state, device_id: 'd1' },
      currentUserId: null,
      ipHash: 'h',
      locale: 'ru',
    });
    expect(r1.kind).toBe('signed_in');
    const tokenBody = new URLSearchParams(calls.find((c) => c.url.endsWith('/oauth2/auth'))!.body);
    expect(tokenBody.get('device_id')).toBe('d1');
    expect(tokenBody.get('code_verifier')).toBe(
      openState(SECRET, first.sealedState, clock)!.verifier,
    );

    const second = begin('vk');
    const r2 = await oauth.finish({
      provider: 'vk',
      sealedState: second.sealedState,
      query: { code: 'c2', state: second.state, device_id: 'd1' },
      currentUserId: null,
      ipHash: 'h',
      locale: 'ru',
    });
    if (r1.kind !== 'signed_in' || r2.kind !== 'signed_in') throw new Error('expected sign in');
    const u1 = await validateSession(db, r1.token, clock);
    const u2 = await validateSession(db, r2.token, clock);
    expect(u1!.userId).toBe(u2!.userId);
    const [identity] = await db
      .select()
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.subject, '777'));
    expect(identity!.email).toBe('vk.user@mail.ru');
  });

  it('чужой или подделанный state отклоняется', async () => {
    const { sealedState } = begin('yandex');
    await expect(
      oauth.finish({
        provider: 'yandex',
        sealedState,
        query: { code: 'c', state: 'forged' },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow(OAuthError);
    await expect(
      oauth.finish({
        provider: 'yandex',
        sealedState: sealedState + 'x',
        query: { code: 'c', state: 'x' },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow('invalid_state');
  });

  it('состояние истекает через 10 минут', async () => {
    const { sealedState, state } = begin('yandex');
    clock = new Date(clock.getTime() + 10 * 60_000 + 1);
    await expect(
      oauth.finish({
        provider: 'yandex',
        sealedState,
        query: { code: 'c', state },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow('invalid_state');
  });

  it('аккаунты не объединяются по совпадению email: Яндекс с тем же адресом — новый аккаунт', async () => {
    const emailUser = await newUser();
    await db.insert(schema.authIdentities).values({
      userId: emailUser.userId,
      provider: 'email',
      subject: 'same@ya.ru',
      email: 'same@ya.ru',
      emailVerifiedAt: clock,
      passwordHash: 'x',
    });
    profile.yandex = { id: 'ya-same', default_email: 'same@ya.ru' };
    const { sealedState, state } = begin('yandex');
    const r = await oauth.finish({
      provider: 'yandex',
      sealedState,
      query: { code: 'c', state },
      currentUserId: null,
      ipHash: 'h',
      locale: 'ru',
    });
    if (r.kind !== 'signed_in') throw new Error('expected sign in');
    expect((await validateSession(db, r.token, clock))!.userId).not.toBe(emailUser.userId);
  });

  it('привязка Яндекс ID к своему аккаунту — только после входа', async () => {
    profile.yandex = { id: 'ya-link', default_email: 'link@ya.ru' };
    const anon = begin('yandex', 'link');
    await expect(
      oauth.finish({
        provider: 'yandex',
        sealedState: anon.sealedState,
        query: { code: 'c', state: anon.state },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow('not_signed_in');

    const me = await newUser();
    const flow = begin('yandex', 'link');
    expect(
      await oauth.finish({
        provider: 'yandex',
        sealedState: flow.sealedState,
        query: { code: 'c', state: flow.state },
        currentUserId: me.userId,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).toEqual({ kind: 'linked' });

    const other = await newUser();
    const steal = begin('yandex', 'link');
    await expect(
      oauth.finish({
        provider: 'yandex',
        sealedState: steal.sealedState,
        query: { code: 'c', state: steal.state },
        currentUserId: other.userId,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow('already_linked_elsewhere');
  });

  it('отказ пользователя у провайдера', async () => {
    const { sealedState, state } = begin('vk');
    await expect(
      oauth.finish({
        provider: 'vk',
        sealedState,
        query: { error: 'access_denied', state },
        currentUserId: null,
        ipHash: 'h',
        locale: 'ru',
      }),
    ).rejects.toThrow('access_denied');
  });
});
