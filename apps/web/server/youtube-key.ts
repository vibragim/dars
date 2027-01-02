import { eq } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { audit } from './audit';
import { decrypt, deriveKey, encrypt } from './crypto';
import { fetchLimited } from './fetch-limited';
import { apiError, type PlaylistError } from './youtube';

const { siteSettings } = schema;

/**
 * Ключ YouTube Data API, который лектор вставляет в кабинете. В базе — только
 * шифртекст (AES-256-GCM, ключ выводится из AUTH_SECRET, как у TOTP); наружу
 * ключ не отдаётся и в журнал не пишется. Ключ из .env — запасной.
 */
const KEY = 'secret.youtube_api_key';
const FORMAT = /^[A-Za-z0-9_-]{20,100}$/;

export type YoutubeKeySource = 'cabinet' | 'env' | null;

export function createYoutubeKey(deps: {
  db: Database;
  secret: string;
  envKey?: string | undefined;
  fetch: typeof fetch;
}) {
  const { db } = deps;
  const key = deriveKey(deps.secret, 'youtube-api-key');

  async function stored(): Promise<string | null> {
    const [row] = await db
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, KEY));
    if (typeof row?.value !== 'string') return null;
    try {
      return decrypt(key, row.value);
    } catch {
      // сменили AUTH_SECRET: старый ключ не прочитать, лектор вставит его заново
      console.error('youtube key: cannot decrypt, enter it again');
      return null;
    }
  }

  return {
    async get(): Promise<string | undefined> {
      return (await stored()) ?? (deps.envKey || undefined);
    },

    async source(): Promise<YoutubeKeySource> {
      if ((await stored()) !== null) return 'cabinet';
      return deps.envKey ? 'env' : null;
    },

    /** Проверить ключ настоящим запросом (1 единица квоты) и сохранить. */
    async save(
      actorId: string,
      input: string,
    ): Promise<{ ok: true } | { ok: false; error: 'bad_key_format' | PlaylistError }> {
      const value = input.trim();
      if (!FORMAT.test(value)) return { ok: false, error: 'bad_key_format' };
      const r = await fetchLimited(
        deps.fetch,
        `https://www.googleapis.com/youtube/v3/i18nLanguages?${new URLSearchParams({ part: 'id', key: value })}`,
        { timeoutMs: 10_000, accept: 'application/json' },
      );
      if (r.status !== 200) {
        const error = r.status === 0 ? 'unavailable' : apiError(r.status, r.body);
        // 403 с незнакомой причиной — ключ ограничен (сайтом, адресом, другим API)
        return {
          ok: false,
          error: r.status === 403 && error === 'unavailable' ? 'bad_key' : error,
        };
      }
      const encrypted = encrypt(key, value);
      await db.transaction(async (tx) => {
        await tx
          .insert(siteSettings)
          .values({ key: KEY, value: encrypted })
          .onConflictDoUpdate({
            target: siteSettings.key,
            set: { value: encrypted, updatedAt: new Date() },
          });
        await audit(tx, { actorId, action: 'youtube.key.set', entity: 'site' });
      });
      return { ok: true };
    },

    async remove(actorId: string): Promise<void> {
      await db.transaction(async (tx) => {
        const rows = await tx
          .delete(siteSettings)
          .where(eq(siteSettings.key, KEY))
          .returning({ key: siteSettings.key });
        if (rows.length) await audit(tx, { actorId, action: 'youtube.key.remove', entity: 'site' });
      });
    },
  };
}

export type YoutubeKey = ReturnType<typeof createYoutubeKey>;
