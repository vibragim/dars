import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { ROLES, type Role } from '@it/shared';
import { startTestDb } from '../test/db';
import {
  CHANGE_LIMIT,
  createNotifications,
  DEFAULT_SETTINGS,
  MAX_DEVICES,
  MAX_FOLLOWS,
  notifyActor,
  type NotifyActor,
  type Notifications,
} from './notifications';
import { generatePushKeys } from './web-push';

/**
 * Свои уведомления (ADR 0020): что сообщать и куда, push в браузере, «Следить
 * за плейлистом». Всё — только своё и только для вошедших (notify.subscribe).
 */

let db: Database;
let stop: () => Promise<void>;
let clock: Date;
let service: Notifications;
const people = new Map<Role, NotifyActor>();
const SIGNED_IN = ['teacher', 'admin', 'editor', 'moderator', 'assistant', 'listener'] as const;
const guest: NotifyActor = { userId: '00000000-0000-4000-8000-000000000000', role: 'guest' };
const as = (role: Role): NotifyActor => people.get(role) ?? guest;

let serial = 0;
const browser = (host = 'fcm.googleapis.com') => {
  serial += 1;
  return {
    endpoint: `https://${host}/fcm/send/device-${serial}`,
    p256dh: generatePushKeys().publicKey,
    auth: randomBytes(16).toString('base64url'),
  };
};

async function reader(opts: { verified?: boolean } = {}): Promise<NotifyActor> {
  const [u] = await db.insert(schema.users).values({ role: 'listener' }).returning();
  if (opts.verified !== undefined) {
    serial += 1;
    const email = `reader${serial}@example.test`;
    await db.insert(schema.authIdentities).values({
      userId: u!.id,
      provider: 'email',
      subject: email,
      email,
      emailVerifiedAt: opts.verified ? new Date() : null,
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$test$test',
    });
  }
  return { userId: u!.id, role: 'listener' };
}

/**
 * Плейлист с одним опубликованным уроком: пустой плейлист слушатель не видит,
 * и следить за ним нельзя. sectionId — раздел (скрытый раздел прячет плейлист).
 */
async function playlist(
  status: 'draft' | 'published' = 'published',
  deleted = false,
  opts: { empty?: boolean; sectionId?: string } = {},
) {
  serial += 1;
  const [row] = await db
    .insert(schema.collections)
    .values({
      kind: 'playlist',
      slug: `kniga-${serial}`,
      title: { ru: `Книга ${serial}` },
      status,
      deletedAt: deleted ? new Date() : null,
      sectionId: opts.sectionId ?? null,
    })
    .returning({ id: schema.collections.id, slug: schema.collections.slug });
  if (!opts.empty) {
    const at = new Date();
    const [item] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug: `urok-${serial}`,
        title: { ru: 'Урок 1' },
        status: 'published',
        verifiedBy: as('teacher').userId,
        verifiedAt: at,
        publishedAt: at,
      })
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values({ collectionId: row!.id, contentItemId: item!.id, position: 1 });
  }
  return row!;
}

async function hiddenSection() {
  serial += 1;
  const [row] = await db
    .insert(schema.sections)
    .values({
      key: `hidden-${serial}`,
      kind: 'playlists',
      navKey: 'lectures',
      label: { ru: 'Скрытый раздел' },
      position: 100 + serial,
      visible: false,
    })
    .returning({ id: schema.sections.id });
  return row!.id;
}

const devices = async (userId: string) =>
  db
    .select({ endpoint: schema.pushSubscriptions.endpoint })
    .from(schema.pushSubscriptions)
    .where(eq(schema.pushSubscriptions.userId, userId));

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  for (const role of SIGNED_IN) {
    const [u] = await db.insert(schema.users).values({ role }).returning();
    people.set(role, { userId: u!.id, role });
  }
});
afterAll(async () => stop?.());

beforeEach(async () => {
  clock = new Date();
  // свой ограничитель частоты в каждом тесте
  service = createNotifications({ db, now: () => clock });
  await db.execute(sql`DELETE FROM push_subscriptions`);
  await db.execute(sql`DELETE FROM collection_follows`);
  await db.execute(sql`DELETE FROM notification_settings`);
});

describe('только своё и только вошедшим', () => {
  it('гость ничего не настраивает', async () => {
    const list = await playlist();
    expect(await service.state(guest)).toBeNull();
    expect(await service.state(null)).toBeNull();
    for (const action of [
      service.update(guest, { news: false }),
      service.follow(guest, list.id),
      service.unfollow(guest, list.id),
      service.subscribe(guest, browser()),
      service.unsubscribe(guest, browser().endpoint),
      service.resubscribe(guest, { oldEndpoint: browser().endpoint, ...browser() }),
    ]) {
      expect(await action).toEqual({ ok: false, error: 'forbidden' });
    }
    expect(await service.followState(guest, list.id)).toEqual({
      following: false,
      reaches: false,
      off: null,
    });
    expect(await service.device(guest, browser().endpoint)).toBe(false);
  });

  it('все вошедшие роли настраивают свои уведомления', async () => {
    for (const role of ROLES.filter((r) => r !== 'guest')) {
      expect([role, (await service.update(as(role), { reviews: false })).ok]).toEqual([role, true]);
    }
  });

  it('член команды без кода из приложения действует как слушатель', () => {
    const user = { userId: 'u', role: 'teacher', mfaSatisfied: false } as const;
    expect(notifyActor(user as never)).toEqual({ userId: 'u', role: 'listener' });
  });
});

describe('настройки', () => {
  it('по умолчанию писем нет, темы включены', async () => {
    const me = await reader();
    expect(await service.state(me)).toEqual({
      ...DEFAULT_SETTINGS,
      email: false,
      news: true,
      lessons: true,
      reviews: true,
      hasEmail: false,
      emailAddress: null,
      devices: 0,
      follows: [],
    });
  });

  it('письма — только на подтверждённую почту', async () => {
    const unverified = await reader({ verified: false });
    expect(await service.update(unverified, { email: true })).toEqual({
      ok: false,
      error: 'no_email',
    });
    const verified = await reader({ verified: true });
    expect(await service.update(verified, { email: true })).toMatchObject({ ok: true });
    expect(await service.state(verified)).toMatchObject({
      email: true,
      hasEmail: true,
      emailAddress: expect.stringMatching(/^reader\d+@example\.test$/),
    });
    // неподтверждённый адрес не показывается: письма на него не уйдут
    expect(await service.state(unverified)).toMatchObject({ hasEmail: false, emailAddress: null });
  });

  it('меняется только то, что прислали; чужие настройки не трогаются', async () => {
    const me = await reader();
    const other = await reader();
    await service.update(other, { lessons: false });
    expect(await service.update(me, { news: false })).toEqual({
      ok: true,
      settings: { email: false, news: false, lessons: true, reviews: true },
    });
    expect(await service.update(me, { reviews: false })).toEqual({
      ok: true,
      settings: { email: false, news: false, lessons: true, reviews: false },
    });
    expect(await service.state(other)).toMatchObject({ news: true, lessons: false });
  });

  it('несколько переключателей сразу: ни одно изменение не теряется', async () => {
    const me = await reader({ verified: true });
    await service.update(me, { email: true });
    const results = await Promise.all([
      service.update(me, { email: false }),
      service.update(me, { news: false }),
      service.update(me, { lessons: false }),
      service.update(me, { reviews: false }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await service.state(me)).toMatchObject({
      email: false,
      news: false,
      lessons: false,
      reviews: false,
    });
  });

  it('частые изменения ограничены', async () => {
    const me = await reader();
    for (let i = 0; i < CHANGE_LIMIT.max; i += 1) {
      expect((await service.update(me, { news: i % 2 === 0 })).ok).toBe(true);
    }
    expect(await service.update(me, { news: true })).toEqual({
      ok: false,
      error: 'too_many',
      retryAfterSec: CHANGE_LIMIT.windowMs / 1000,
    });
    expect(await service.follow(me, (await playlist()).id)).toMatchObject({
      ok: false,
      error: 'too_many',
    });
    // у другого человека — свой счёт
    expect((await service.update(await reader(), { news: false })).ok).toBe(true);
    clock = new Date(clock.getTime() + CHANGE_LIMIT.windowMs);
    expect((await service.update(me, { news: true })).ok).toBe(true);
  });
});

describe('«Следить за плейлистом»', () => {
  it('следить можно только за плейлистом, который видит слушатель', async () => {
    const me = await reader();
    for (const list of [
      await playlist('draft'),
      await playlist('published', true),
      await playlist('published', false, { empty: true }),
      await playlist('published', false, { sectionId: await hiddenSection() }),
    ]) {
      expect(await service.follow(me, list.id)).toEqual({ ok: false, error: 'not_found' });
    }
    expect(await service.follow(me, 'не-uuid')).toEqual({ ok: false, error: 'not_found' });
    const list = await playlist();
    expect(await service.follow(me, list.id)).toEqual({ ok: true });
    expect(await service.follow(me, list.id.toUpperCase())).toEqual({ ok: true });
    expect(await service.followState(me, list.id)).toMatchObject({ following: true });
    expect((await service.state(me))!.follows).toEqual([
      { id: list.id, slug: list.slug, title: expect.objectContaining({ ru: expect.any(String) }) },
    ]);
    expect(await service.followState(await reader(), list.id)).toMatchObject({ following: false });
    expect(await service.unfollow(me, list.id)).toEqual({ ok: true });
    expect(await service.followState(me, list.id)).toMatchObject({ following: false });
  });

  it('«Следить» говорит, дойдёт ли весть о новом уроке: есть куда и тема включена', async () => {
    const list = await playlist();
    const me = await reader({ verified: true });
    await service.follow(me, list.id);
    // писем по умолчанию нет, push не включён: узнает только на сайте
    expect(await service.followState(me, list.id)).toEqual({
      following: true,
      reaches: false,
      off: 'channels',
    });
    await service.update(me, { email: true });
    expect(await service.followState(me, list.id)).toEqual({
      following: true,
      reaches: true,
      off: null,
    });
    // каналы есть, а тема выключена — подсказка о теме, а не о каналах
    await service.update(me, { lessons: false });
    expect(await service.followState(me, list.id)).toEqual({
      following: true,
      reaches: false,
      off: 'lessons',
    });
    await service.update(me, { email: false });
    expect(await service.followState(me, list.id)).toEqual({
      following: true,
      reaches: false,
      off: 'both',
    });
    const other = await reader();
    await service.follow(other, list.id);
    await service.subscribe(other, browser());
    expect(await service.followState(other, list.id)).toEqual({
      following: true,
      reaches: true,
      off: null,
    });
  });

  it('плейлист сняли с сайта или скрыли раздел — из списка «слежу» он пропадает', async () => {
    const me = await reader();
    const list = await playlist();
    const other = await playlist();
    await service.follow(me, list.id);
    await service.follow(me, other.id);
    await db
      .update(schema.collections)
      .set({ status: 'draft' })
      .where(eq(schema.collections.id, list.id));
    await db
      .update(schema.collections)
      .set({ sectionId: await hiddenSection() })
      .where(eq(schema.collections.id, other.id));
    expect((await service.state(me))!.follows).toEqual([]);
  });

  it('за сколькими плейлистами следить — есть предел', async () => {
    const me = await reader();
    await db.execute(sql`
      INSERT INTO collections (id, kind, slug, title, status)
      SELECT gen_random_uuid(), 'playlist', 'limit-' || g,
             jsonb_build_object('ru', 'Плейлист ' || g), 'published'
        FROM generate_series(1, ${MAX_FOLLOWS}) g`);
    await db.execute(sql`
      INSERT INTO collection_follows (user_id, collection_id)
      SELECT ${me.userId}::uuid, id FROM collections WHERE slug LIKE 'limit-%'`);
    expect(await service.follow(me, (await playlist()).id)).toEqual({ ok: false, error: 'limit' });
  });
});

describe('push в браузере', () => {
  it('принимается только адрес службы push браузера и ключи на кривой P-256', async () => {
    const me = await reader();
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://evil.example/fcm/send/x',
      'https://fcm.googleapis.com:8443/fcm/send/x',
      'https://user:pw@fcm.googleapis.com/fcm/send/x',
      'https://169.254.169.254/latest/meta-data',
      `https://fcm.googleapis.com/${'a'.repeat(2000)}`,
    ]) {
      expect([
        endpoint.slice(0, 50),
        await service.subscribe(me, { ...browser(), endpoint }),
      ]).toEqual([endpoint.slice(0, 50), { ok: false, error: 'bad_endpoint' }]);
    }
    const good = browser();
    expect(await service.subscribe(me, { ...good, p256dh: 'B'.repeat(87) })).toEqual({
      ok: false,
      error: 'bad_keys',
    });
    expect(await service.subscribe(me, { ...good, auth: 'short' })).toEqual({
      ok: false,
      error: 'bad_keys',
    });
    expect(await service.subscribe(me, good)).toEqual({ ok: true });
    expect(await service.device(me, good.endpoint)).toBe(true);
    expect((await service.state(me))!.devices).toBe(1);
  });

  it('ключи с «=» и в обычном base64 приводятся к виду base64url', async () => {
    const me = await reader();
    const raw = browser();
    const padded = {
      ...raw,
      p256dh: `${raw.p256dh.replace(/-/g, '+').replace(/_/g, '/')}=`,
      auth: `${raw.auth}==`,
    };
    expect(await service.subscribe(me, padded)).toEqual({ ok: true });
    const [row] = await db
      .select()
      .from(schema.pushSubscriptions)
      .where(eq(schema.pushSubscriptions.endpoint, raw.endpoint));
    expect([row!.p256dh, row!.auth]).toEqual([raw.p256dh, raw.auth]);
  });

  it('браузер, где вошли под другим аккаунтом, переходит к нему', async () => {
    const first = await reader();
    const second = await reader();
    const shared = browser();
    await service.subscribe(first, shared);
    expect(await service.subscribe(second, shared)).toEqual({ ok: true });
    expect(await service.device(first, shared.endpoint)).toBe(false);
    expect(await service.device(second, shared.endpoint)).toBe(true);
    // чужой браузер отписать нельзя
    await service.unsubscribe(first, shared.endpoint);
    expect(await service.device(second, shared.endpoint)).toBe(true);
    await service.unsubscribe(second, shared.endpoint);
    expect(await service.device(second, shared.endpoint)).toBe(false);
  });

  it('браузер сменил подписку: переносится только своя, чужую не забрать', async () => {
    const owner = await reader();
    const next = await reader();
    const old = browser();
    await service.subscribe(owner, old);
    const fresh = browser();
    // в браузере теперь вошёл другой человек: подписку прежнего он не получает
    expect(await service.resubscribe(next, { oldEndpoint: old.endpoint, ...fresh })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await devices(next.userId)).toEqual([]);
    expect(await devices(owner.userId)).toEqual([{ endpoint: old.endpoint }]);
    // свой — переносится: старый адрес уходит, новый получает push
    expect(await service.resubscribe(owner, { oldEndpoint: old.endpoint, ...fresh })).toEqual({
      ok: true,
    });
    expect(await devices(owner.userId)).toEqual([{ endpoint: fresh.endpoint }]);
    // кривой новый адрес не принимается, старый остаётся
    const third = browser();
    await service.subscribe(owner, third);
    expect(
      await service.resubscribe(owner, {
        oldEndpoint: third.endpoint,
        ...browser(),
        endpoint: 'https://evil.example/x',
      }),
    ).toEqual({ ok: false, error: 'bad_endpoint' });
    expect((await devices(owner.userId)).map((d) => d.endpoint).sort()).toEqual(
      [fresh.endpoint, third.endpoint].sort(),
    );
  });

  it('push можно выключить на других своих устройствах, этот остаётся', async () => {
    const me = await reader();
    const other = await reader();
    const here = browser();
    await service.subscribe(me, here);
    await service.subscribe(me, browser());
    await service.subscribe(me, browser());
    const theirs = browser();
    await service.subscribe(other, theirs);
    expect(await service.unsubscribeOthers(me, here.endpoint)).toEqual({ ok: true, removed: 2 });
    expect(await devices(me.userId)).toEqual([{ endpoint: here.endpoint }]);
    // без адреса этого браузера — выключается везде; чужие не трогаются
    expect(await service.unsubscribeOthers(me, null)).toEqual({ ok: true, removed: 1 });
    expect(await devices(me.userId)).toEqual([]);
    expect(await devices(other.userId)).toEqual([{ endpoint: theirs.endpoint }]);
    expect(await service.unsubscribeOthers(guest, null)).toEqual({
      ok: false,
      error: 'forbidden',
    });
  });

  it(`у человека не больше ${MAX_DEVICES} браузеров: новые вытесняют старые`, async () => {
    const me = await reader();
    const all = [];
    for (let i = 0; i <= MAX_DEVICES; i += 1) {
      const b = browser(i % 2 === 0 ? 'fcm.googleapis.com' : 'updates.push.services.mozilla.com');
      all.push(b.endpoint);
      expect(await service.subscribe(me, b)).toEqual({ ok: true });
    }
    const kept = (await devices(me.userId)).map((d) => d.endpoint).sort();
    expect(kept).toEqual(all.slice(1).sort());
  });
});
