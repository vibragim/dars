import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '@it/db';
import { schema } from '@it/db';
import type { Locale } from '@it/shared';
import { CONSENT_VERSION } from '@/lib/privacy';
import { audit } from '../audit';
import { decrypt, deriveKey, encrypt, randomToken, safeEqual } from '../crypto';
import { createSession } from './session';

const { authIdentities, users } = schema;

export type OAuthProvider = 'vk' | 'yandex';
export const OAUTH_PROVIDERS: readonly OAuthProvider[] = ['vk', 'yandex'];

export type OAuthClient = { clientId: string; clientSecret?: string | undefined };
export type OAuthProfile = { subject: string; email: string | null; emailVerified: boolean };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Описание провайдеров (OAuth 2.1, Authorization Code + PKCE S256).
 * VK ID: https://id.vk.ru/about/business/go/docs/ru/vkid/latest/oauth
 * Яндекс ID: https://yandex.ru/dev/id/doc/ru/codes/code-url
 */
const PROVIDERS: Record<
  OAuthProvider,
  {
    authorizeUrl: string;
    scope: string;
    exchange: (p: {
      fetch: FetchLike;
      client: OAuthClient;
      code: string;
      verifier: string;
      redirectUri: string;
      state: string;
      deviceId?: string | undefined;
    }) => Promise<OAuthProfile>;
  }
> = {
  vk: {
    authorizeUrl: 'https://id.vk.ru/authorize',
    scope: 'vkid.personal_info email',
    async exchange({ fetch, client, code, verifier, redirectUri, state, deviceId }) {
      if (!deviceId) throw new OAuthError('missing_device_id');
      const token = await postForm(fetch, 'https://id.vk.ru/oauth2/auth', {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: client.clientId,
        device_id: deviceId,
        redirect_uri: redirectUri,
        state,
      });
      const accessToken = z.object({ access_token: z.string().min(1) }).parse(token).access_token;
      const info = z
        .object({
          user: z.object({
            user_id: z.union([z.string(), z.number()]),
            email: z.string().optional(),
          }),
        })
        .parse(
          await postForm(fetch, 'https://id.vk.ru/oauth2/user_info', {
            access_token: accessToken,
            client_id: client.clientId,
          }),
        );
      // VK ID отдаёт email только подтверждённый.
      const email = info.user.email?.trim().toLowerCase() || null;
      return { subject: String(info.user.user_id), email, emailVerified: email !== null };
    },
  },
  yandex: {
    authorizeUrl: 'https://oauth.yandex.ru/authorize',
    scope: 'login:email login:info',
    async exchange({ fetch, client, code, verifier }) {
      const token = await postForm(fetch, 'https://oauth.yandex.ru/token', {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      });
      const accessToken = z.object({ access_token: z.string().min(1) }).parse(token).access_token;
      const res = await fetch('https://login.yandex.ru/info?format=json', {
        headers: { Authorization: `OAuth ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new OAuthError('profile_failed');
      const info = z
        .object({ id: z.string().min(1), default_email: z.string().optional() })
        .parse(await res.json());
      // default_email у Яндекса — подтверждённый адрес аккаунта.
      const email = info.default_email?.trim().toLowerCase() || null;
      return { subject: info.id, email, emailVerified: email !== null };
    },
  },
};

export class OAuthError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

async function postForm(
  fetch: FetchLike,
  url: string,
  params: Record<string, string>,
): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new OAuthError('token_exchange_failed');
  return res.json();
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Состояние между началом входа и возвратом: httpOnly-cookie на 10 минут. */
const StateSchema = z.object({
  provider: z.enum(['vk', 'yandex']),
  state: z.string(),
  verifier: z.string(),
  intent: z.enum(['login', 'link']),
  /** Отмечено согласие на обработку данных: без него новый аккаунт не создаётся. */
  consent: z.boolean(),
  exp: z.number(),
});
export type OAuthState = z.infer<typeof StateSchema>;
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
/** Куда вернуть после входа через VK ID или Яндекс ID. */
export const OAUTH_NEXT_COOKIE = 'it_oauth_next';
export const OAUTH_COOKIE = 'it_oauth';

/** Состояние шифруется (AES-GCM): code_verifier не виден даже в cookie, подмена обнаруживается. */
export function sealState(secret: string, value: OAuthState): string {
  return encrypt(deriveKey(secret, 'oauth-state'), JSON.stringify(value));
}

export function openState(
  secret: string,
  sealed: string | undefined,
  now: Date,
): OAuthState | null {
  if (!sealed) return null;
  try {
    const parsed = StateSchema.parse(JSON.parse(decrypt(deriveKey(secret, 'oauth-state'), sealed)));
    return parsed.exp > now.getTime() ? parsed : null;
  } catch {
    return null;
  }
}

export function createOAuth(deps: {
  db: Database;
  appUrl: string;
  secret: string;
  clients: Partial<Record<OAuthProvider, OAuthClient>>;
  /** Можно ли создавать новые аккаунты (указан оператор персональных данных). */
  registrationOpen: () => Promise<boolean>;
  fetch?: FetchLike;
  now?: () => Date;
}) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
  /** redirect_uri строится только из APP_URL: белый список из одного адреса на провайдера. */
  const redirectUri = (provider: OAuthProvider) =>
    `${deps.appUrl}/api/auth/oauth/${provider}/callback`;

  function clientFor(provider: OAuthProvider): OAuthClient {
    const client = deps.clients[provider];
    if (!client?.clientId) throw new OAuthError('provider_not_configured');
    return client;
  }

  return {
    isConfigured(provider: OAuthProvider): boolean {
      return Boolean(deps.clients[provider]?.clientId);
    },

    /** Начало входа: адрес провайдера и запечатанное состояние для cookie. */
    start(
      provider: OAuthProvider,
      intent: 'login' | 'link',
      consent = false,
    ): { url: string; sealedState: string } {
      const client = clientFor(provider);
      const state = randomToken();
      const verifier = randomToken(48); // 64 символа, в пределах 43–128 по RFC 7636
      const config = PROVIDERS[provider];
      const url = new URL(config.authorizeUrl);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: client.clientId,
        redirect_uri: redirectUri(provider),
        scope: config.scope,
        state,
        code_challenge: pkceChallenge(verifier),
        code_challenge_method: 'S256',
      }).toString();
      const sealedState = sealState(deps.secret, {
        provider,
        state,
        verifier,
        intent,
        consent,
        exp: now().getTime() + OAUTH_STATE_TTL_MS,
      });
      return { url: url.toString(), sealedState };
    },

    /**
     * Возврат от провайдера. Привязка к существующему аккаунту — только когда
     * пользователь уже вошёл (intent=link); по совпадению email аккаунты не
     * объединяются, иначе чужой VK с тем же адресом получил бы доступ.
     */
    async finish(p: {
      provider: OAuthProvider;
      sealedState: string | undefined;
      query: {
        code?: string | null;
        state?: string | null;
        device_id?: string | null;
        error?: string | null;
      };
      currentUserId: string | null;
      ipHash: string;
      /** «Chrome, Windows» — для списка устройств. */
      device?: string;
      /** Язык нового аккаунта. */
      locale: Locale;
    }): Promise<{ kind: 'signed_in'; token: string; expiresAt: Date } | { kind: 'linked' }> {
      const saved = openState(deps.secret, p.sealedState, now());
      if (!saved || saved.provider !== p.provider) throw new OAuthError('invalid_state');
      if (!p.query.state || !safeEqual(p.query.state, saved.state))
        throw new OAuthError('invalid_state');
      if (p.query.error) throw new OAuthError('access_denied');
      if (!p.query.code) throw new OAuthError('missing_code');

      const profile = await PROVIDERS[p.provider].exchange({
        fetch: fetchImpl,
        client: clientFor(p.provider),
        code: p.query.code,
        verifier: saved.verifier,
        redirectUri: redirectUri(p.provider),
        state: saved.state,
        deviceId: p.query.device_id ?? undefined,
      });

      const [existing] = await db
        .select({ userId: authIdentities.userId, status: users.status, deletedAt: users.deletedAt })
        .from(authIdentities)
        .innerJoin(users, eq(users.id, authIdentities.userId))
        .where(
          and(eq(authIdentities.provider, p.provider), eq(authIdentities.subject, profile.subject)),
        );

      if (saved.intent === 'link') {
        if (!p.currentUserId) throw new OAuthError('not_signed_in');
        if (existing && existing.userId !== p.currentUserId)
          throw new OAuthError('already_linked_elsewhere');
        if (!existing) {
          await db.insert(authIdentities).values({
            userId: p.currentUserId,
            provider: p.provider,
            subject: profile.subject,
            email: profile.email,
            emailVerifiedAt: profile.emailVerified ? now() : null,
          });
          await audit(db, {
            actorId: p.currentUserId,
            action: `auth.${p.provider}_linked`,
            entity: 'user',
            entityId: p.currentUserId,
            ipHash: p.ipHash,
          });
        }
        return { kind: 'linked' };
      }

      let userId: string;
      if (existing) {
        if (existing.status !== 'active' || existing.deletedAt)
          throw new OAuthError('account_disabled');
        userId = existing.userId;
        await db
          .update(authIdentities)
          .set({ lastUsedAt: now() })
          .where(
            and(
              eq(authIdentities.provider, p.provider),
              eq(authIdentities.subject, profile.subject),
            ),
          );
      } else {
        if (!(await deps.registrationOpen())) throw new OAuthError('registration_closed');
        if (!saved.consent) throw new OAuthError('consent_required');
        userId = await db.transaction(async (tx) => {
          const [user] = await tx
            .insert(users)
            .values({ locale: p.locale, consentVersion: CONSENT_VERSION, consentAt: now() })
            .returning({ id: users.id });
          if (!user) throw new Error('user insert failed');
          await tx.insert(authIdentities).values({
            userId: user.id,
            provider: p.provider,
            subject: profile.subject,
            email: profile.email,
            emailVerifiedAt: profile.emailVerified ? now() : null,
          });
          await audit(tx, {
            actorId: user.id,
            action: `auth.register_${p.provider}`,
            entity: 'user',
            entityId: user.id,
            ipHash: p.ipHash,
          });
          return user.id;
        });
      }
      const session = await createSession(db, userId, now(), { device: p.device });
      await audit(db, {
        actorId: userId,
        action: `auth.login_${p.provider}`,
        entity: 'user',
        entityId: userId,
        ipHash: p.ipHash,
      });
      return { kind: 'signed_in', ...session };
    },
  };
}

export type OAuth = ReturnType<typeof createOAuth>;
