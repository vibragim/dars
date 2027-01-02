import { and, asc, desc, eq, ne, notInArray, sql } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { can, type LocalizedText, type Role } from '@it/shared';
import { effectiveRole } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { uuidOf } from './ids';
import { verifiedEmail } from './notify-audience';
import { createLimiter } from './rate-limit';
import { withCleanErrors } from './service-failure';
import { visibleCollection } from './visibility';
import { allowedPushEndpoint, pushTargetKeys } from './web-push';

const { collectionFollows, collections, notificationSettings, pushSubscriptions } = schema;

/**
 * Свои уведомления слушателя (ADR 0020): что сообщать и куда, push в этом
 * браузере, «Следить за плейлистом». Всё — только своё (notify.subscribe, все
 * вошедшие); чужие настройки, подписки и список «слежу» не отдаёт ни один метод.
 */

/** Сколько браузеров одного человека получают push: новые вытесняют старые. */
export const MAX_DEVICES = 10;
/** Сколько плейлистов можно отслеживать. */
export const MAX_FOLLOWS = 300;
/** Изменений настроек, подписок и «слежу» от одного человека за окно. */
export const CHANGE_LIMIT = { max: 60, windowMs: 60_000 } as const;

export type NotifyActor = { userId: string; role: Role };
export const notifyActor = (user: SessionUser): NotifyActor => ({
  userId: user.userId,
  role: effectiveRole(user),
});

export type NotifyTopics = { news: boolean; lessons: boolean; reviews: boolean };
export type NotifySettings = NotifyTopics & { email: boolean };

export type NotifyState = NotifySettings & {
  /** Есть подтверждённая почта: письма можно включить. */
  hasEmail: boolean;
  /** Куда уходят письма — сам человек видит свой адрес на своей странице. */
  emailAddress: string | null;
  /** Сколько браузеров получают push. */
  devices: number;
  /** Плейлисты, за которыми человек следит, — новые первыми. */
  follows: Array<{ id: string; slug: string; title: LocalizedText }>;
};

type Fail<E extends string> = { ok: false; error: E };
export type TooMany = { ok: false; error: 'too_many'; retryAfterSec: number };

export const DEFAULT_SETTINGS: NotifySettings = {
  email: false,
  news: true,
  lessons: true,
  reviews: true,
};

const SETTING_KEYS = ['email', 'news', 'lessons', 'reviews'] as const;

/**
 * Почему весть о новом уроке не дойдёт: выключена тема «Новые уроки», некуда
 * доставить (ни писем, ни push) или и то и другое; null — дойдёт.
 */
export type FollowOff = 'lessons' | 'channels' | 'both' | null;

type Tx = Pick<Database, 'insert' | 'select' | 'delete'>;

export function createNotifications(deps: { db: Database; now?: () => Date }) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createLimiter(CHANGE_LIMIT.max, CHANGE_LIMIT.windowMs, () => now().getTime());
  const allowed = (actor: NotifyActor | null): actor is NotifyActor =>
    actor !== null && can(actor.role, 'notify.subscribe');

  const hasEmail = async (userId: string) => (await verifiedEmail(db, userId)) !== null;

  async function settingsOf(userId: string): Promise<NotifySettings> {
    const [row] = await db
      .select({
        email: notificationSettings.email,
        news: notificationSettings.news,
        lessons: notificationSettings.lessons,
        reviews: notificationSettings.reviews,
      })
      .from(notificationSettings)
      .where(eq(notificationSettings.userId, userId));
    return row ?? DEFAULT_SETTINGS;
  }

  /** Плейлист, за которым можно следить, — тот, что видит слушатель (library.ts). */
  async function canFollow(id: string): Promise<boolean> {
    const [row] = await db
      .select({ id: collections.id })
      .from(collections)
      .where(and(eq(collections.id, id), visibleCollection));
    return row !== undefined;
  }

  /**
   * Сохранить подписку этого браузера за человеком; старше MAX_DEVICES —
   * вытесняются. Браузер, где раньше был другой аккаунт, переходит к этому.
   */
  async function saveDevice(
    tx: Tx,
    userId: string,
    endpoint: string,
    keys: { p256dh: string; auth: string },
  ): Promise<void> {
    await tx
      .insert(pushSubscriptions)
      .values({ userId, endpoint, ...keys })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        // браузер подписан заново: самое новое устройство, доставок ещё не было
        set: { userId, ...keys, createdAt: sql`now()`, lastSuccessAt: null, failingSince: null },
      });
    const keep = tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id))
      .limit(MAX_DEVICES);
    await tx
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), notInArray(pushSubscriptions.id, keep)));
  }

  /** Пауза — до работы с базой: и неверные запросы считаются. */
  function busy(actor: NotifyActor): TooMany | null {
    const r = limiter.take(actor.userId);
    return r === true ? null : { ok: false, error: 'too_many', retryAfterSec: r };
  }

  return withCleanErrors('notifications', {
    async state(actor: NotifyActor | null): Promise<NotifyState | null> {
      if (!allowed(actor)) return null;
      const [settings, address, devices, follows] = await Promise.all([
        settingsOf(actor.userId),
        verifiedEmail(db, actor.userId),
        db.$count(pushSubscriptions, eq(pushSubscriptions.userId, actor.userId)),
        db
          .select({ id: collections.id, slug: collections.slug, title: collections.title })
          .from(collectionFollows)
          .innerJoin(collections, eq(collections.id, collectionFollows.collectionId))
          .where(and(eq(collectionFollows.userId, actor.userId), visibleCollection))
          .orderBy(desc(collectionFollows.createdAt), asc(collections.id)),
      ]);
      return { ...settings, hasEmail: address !== null, emailAddress: address, devices, follows };
    },

    /**
     * Включить или выключить каналы и темы. Письма — только на подтверждённую
     * почту. Пишутся только присланные поля: два переключателя, нажатые подряд
     * (или в двух вкладках), не затирают друг друга.
     */
    async update(
      actor: NotifyActor | null,
      patch: { [K in keyof NotifySettings]?: boolean | undefined },
    ): Promise<{ ok: true; settings: NotifySettings } | Fail<'forbidden' | 'no_email'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      if (patch.email === true && !(await hasEmail(actor.userId))) {
        return { ok: false, error: 'no_email' };
      }
      const changes: Partial<NotifySettings> = {};
      for (const key of SETTING_KEYS) {
        const value = patch[key];
        if (value !== undefined) changes[key] = value;
      }
      if (Object.keys(changes).length === 0) {
        return { ok: true, settings: await settingsOf(actor.userId) };
      }
      const [row] = await db
        .insert(notificationSettings)
        .values({ userId: actor.userId, ...DEFAULT_SETTINGS, ...changes })
        .onConflictDoUpdate({
          target: notificationSettings.userId,
          set: { ...changes, updatedAt: sql`now()` },
        })
        .returning({
          email: notificationSettings.email,
          news: notificationSettings.news,
          lessons: notificationSettings.lessons,
          reviews: notificationSettings.reviews,
        });
      return { ok: true, settings: row! };
    },

    /**
     * Следит ли человек за плейлистом и дойдёт ли до него весть о новом уроке:
     * тема «Новые уроки» включена и есть куда доставить (письма на подтверждённую
     * почту или push хотя бы в одном браузере). Иначе кнопка подскажет, что
     * именно включить (off).
     */
    async followState(
      actor: NotifyActor | null,
      rawId: string,
    ): Promise<{ following: boolean; reaches: boolean; off: FollowOff }> {
      const id = uuidOf(rawId);
      if (!allowed(actor) || !id) return { following: false, reaches: false, off: null };
      const [[row], settings, email, devices] = await Promise.all([
        db
          .select({ one: sql<number>`1` })
          .from(collectionFollows)
          .where(
            and(eq(collectionFollows.userId, actor.userId), eq(collectionFollows.collectionId, id)),
          ),
        settingsOf(actor.userId),
        hasEmail(actor.userId),
        db.$count(pushSubscriptions, eq(pushSubscriptions.userId, actor.userId)),
      ]);
      const channel = devices > 0 || (settings.email && email);
      const off: FollowOff =
        settings.lessons && channel
          ? null
          : !settings.lessons && !channel
            ? 'both'
            : settings.lessons
              ? 'channels'
              : 'lessons';
      return { following: row !== undefined, reaches: off === null, off };
    },

    async follow(
      actor: NotifyActor | null,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'limit'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      const id = uuidOf(rawId);
      if (!id || !(await canFollow(id))) return { ok: false, error: 'not_found' };
      const count = await db.$count(collectionFollows, eq(collectionFollows.userId, actor.userId));
      if (count >= MAX_FOLLOWS) return { ok: false, error: 'limit' };
      await db
        .insert(collectionFollows)
        .values({ userId: actor.userId, collectionId: id })
        .onConflictDoNothing();
      return { ok: true };
    },

    async unfollow(
      actor: NotifyActor | null,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      const id = uuidOf(rawId);
      if (id) {
        await db
          .delete(collectionFollows)
          .where(
            and(eq(collectionFollows.userId, actor.userId), eq(collectionFollows.collectionId, id)),
          );
      }
      return { ok: true };
    },

    /**
     * Этот браузер получает push. Адрес — только службы push браузера (иначе
     * обработчик стал бы прокси во внутреннюю сеть); браузер, где раньше был
     * другой аккаунт, переходит к этому. Старше MAX_DEVICES — вытесняются.
     */
    async subscribe(
      actor: NotifyActor | null,
      input: { endpoint: string; p256dh: string; auth: string },
    ): Promise<{ ok: true } | Fail<'forbidden' | 'bad_endpoint' | 'bad_keys'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      const endpoint = input.endpoint.trim();
      if (!allowedPushEndpoint(endpoint)) return { ok: false, error: 'bad_endpoint' };
      const keys = pushTargetKeys(input.p256dh, input.auth);
      if (!keys) return { ok: false, error: 'bad_keys' };
      await db.transaction((tx) => saveDevice(tx, actor.userId, endpoint, keys));
      return { ok: true };
    },

    /**
     * Браузер сам сменил подписку (service worker, pushsubscriptionchange):
     * новая переносится, только если старая — этого же человека. Иначе в браузере,
     * где сейчас вошёл другой, он получил бы чужое устройство, а прежний
     * владелец — молчание вместо явного «push выключен».
     */
    async resubscribe(
      actor: NotifyActor | null,
      input: { oldEndpoint: string; endpoint: string; p256dh: string; auth: string },
    ): Promise<
      { ok: true } | Fail<'forbidden' | 'not_found' | 'bad_endpoint' | 'bad_keys'> | TooMany
    > {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      const endpoint = input.endpoint.trim();
      if (!allowedPushEndpoint(endpoint)) return { ok: false, error: 'bad_endpoint' };
      const keys = pushTargetKeys(input.p256dh, input.auth);
      if (!keys) return { ok: false, error: 'bad_keys' };
      return db.transaction(async (tx) => {
        const old = await tx
          .delete(pushSubscriptions)
          .where(
            and(
              eq(pushSubscriptions.userId, actor.userId),
              eq(pushSubscriptions.endpoint, input.oldEndpoint.trim()),
            ),
          )
          .returning({ id: pushSubscriptions.id });
        if (old.length === 0) return { ok: false as const, error: 'not_found' as const };
        await saveDevice(tx, actor.userId, endpoint, keys);
        return { ok: true as const };
      });
    },

    /**
     * Выключить push на других своих устройствах (забыли выйти на чужом
     * компьютере): все подписки человека, кроме этого браузера (keep).
     */
    async unsubscribeOthers(
      actor: NotifyActor | null,
      keep: string | null,
    ): Promise<{ ok: true; removed: number } | Fail<'forbidden'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      const removed = await db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, actor.userId),
            keep ? ne(pushSubscriptions.endpoint, keep.trim()) : undefined,
          ),
        )
        .returning({ id: pushSubscriptions.id });
      return { ok: true, removed: removed.length };
    },

    /** Этот браузер больше не получает push (только свой адрес). */
    async unsubscribe(
      actor: NotifyActor | null,
      endpoint: string,
    ): Promise<{ ok: true } | Fail<'forbidden'> | TooMany> {
      if (!allowed(actor)) return { ok: false, error: 'forbidden' };
      const wait = busy(actor);
      if (wait) return wait;
      await db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, actor.userId),
            eq(pushSubscriptions.endpoint, endpoint.trim()),
          ),
        );
      return { ok: true };
    },

    /** Этот браузер (адрес подписки) получает push этого человека. */
    async device(actor: NotifyActor | null, endpoint: string): Promise<boolean> {
      if (!allowed(actor) || endpoint.length > 2000) return false;
      const [row] = await db
        .select({ one: sql<number>`1` })
        .from(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, actor.userId),
            eq(pushSubscriptions.endpoint, endpoint.trim()),
          ),
        );
      return row !== undefined;
    },
  });
}

export type Notifications = ReturnType<typeof createNotifications>;
