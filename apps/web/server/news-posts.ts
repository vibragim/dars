import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  or,
  sql,
  TransactionRollbackError,
} from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import { can, cleanLine, cleanMultiline, textLength, type Role } from '@it/shared';
import {
  cleanLink,
  LIVE_PLATFORMS,
  LIVE_WINDOW_MS,
  liveState,
  NEWS_LIMITS,
  type LivePlatform,
  type LiveState,
} from '@/lib/news-limits';
import type { NewsKind } from '@/lib/news-form';
import { dateIn, isCalendarDate, isClockTime, timeIn, zonedTime } from '@/lib/zone-time';
import { audit } from './audit';
import { effectiveRole } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { uuidOf } from './ids';
import { moduleOn } from './modules';
import { noticeState, type NoticeState } from './news-notice';
import { ACTIVE_USER, REACHABLE } from './notify-audience';
import { pgCode } from './pg-error';
import { withCleanErrors } from './service-failure';

const { auditLog, newsPosts, notificationJobs, siteSettings } = schema;

/**
 * Записи «Новостей» (ADR 0020): объявления (расписание, новости) и анонсы эфиров.
 *
 * Права по матрице: announcement.publish — teacher, editor, assistant (создают,
 * правят, публикуют и удаляют); notify.broadcast — только teacher (сообщить
 * подписчикам). Правила продублированы в базе (миграция 0014). Модули: «Новости»
 * (news) — все записи, «Эфиры» (live) — ещё и анонсы эфиров.
 *
 * Рассылку делает обработчик уведомлений; здесь — только очередь: одно задание
 * на человека, у которого включены эти уведомления и есть куда их доставить.
 */

export { cleanLink, LIVE_PLATFORMS, LIVE_WINDOW_MS, NEWS_LIMITS };
export type { LivePlatform, LiveState, NewsKind, NoticeState };

/** Записей на странице списка в кабинете. */
export const TEAM_PAGE_SIZE = 20;
/** Сколько дней «Сегодня» напоминает преподавателю о записи, о которой не сообщали. */
export const UNNOTIFIED_DAYS = 7;

export type NewsActor = { userId: string; role: Role };

/** Кто действует: член команды без пройденного TOTP — с правами слушателя. */
export const newsActor = (user: SessionUser): NewsActor => ({
  userId: user.userId,
  role: effectiveRole(user),
});

export type NewsInput = {
  kind: NewsKind;
  title: string;
  body: string;
  link: string | null;
  /** Эфир: день (ГГГГ-ММ-ДД) и время (ЧЧ:ММ) начала по времени сайта. */
  startsOn: string | null;
  startsTime: string | null;
  platform: LivePlatform | null;
};

export type NewsField = 'title' | 'body' | 'link' | 'startsOn' | 'startsTime' | 'platform';
export type NewsInvalid = {
  ok: false;
  error: 'invalid';
  field: NewsField;
  reason:
    'empty' | 'too_long' | 'bad_link' | 'not_https' | 'bad_date' | 'bad_time' | 'past' | 'too_far';
};

type Fail<E extends string> = { ok: false; error: E };
/** Первая отправка формы дошла, а потом в ней что-то поменяли: запись id уже есть. */
type AlreadySaved = {
  ok: false;
  error: 'already_saved';
  id: string;
  /** Сохранённое уже опубликовано. */
  published: boolean;
  /** Текст тот же, отличается только «черновик или опубликовать». */
  same: boolean;
};

export type NewsPostView = {
  id: string;
  kind: NewsKind;
  title: string;
  body: string;
  link: string | null;
  platform: LivePlatform | null;
  startsAt: Date | null;
  publishedAt: Date;
  /** Эфир: скоро, идёт или прошёл; у объявления — null. */
  live: LiveState | null;
};

export type TeamNewsRow = {
  id: string;
  kind: NewsKind;
  title: string;
  status: 'draft' | 'published';
  startsAt: Date | null;
  publishedAt: Date | null;
  createdAt: Date;
  notifiedAt: Date | null;
};

export type TeamNewsPost = TeamNewsRow & {
  body: string;
  link: string | null;
  platform: LivePlatform | null;
  /** Начало эфира по времени сайта — для формы правки. */
  startsOn: string | null;
  startsTime: string | null;
  live: LiveState | null;
  /**
   * Сообщали ли подписчикам и можно ли ещё раз: после правки текста или новой
   * публикации — да, иначе — нет.
   */
  noticeState: NoticeState;
  /** Версия для публикации: публикуется то, что видел публикующий. */
  version: string;
};

type Deps = { db: Database; now?: () => Date };
type Fields = Pick<
  typeof newsPosts.$inferSelect,
  'title' | 'body' | 'link' | 'startsAt' | 'platform'
>;

/** В записи уже ровно это. */
const sameFields = (row: Fields, next: Fields) =>
  row.title === next.title &&
  row.body === next.body &&
  row.link === next.link &&
  row.platform === next.platform &&
  (row.startsAt?.getTime() ?? null) === (next.startsAt?.getTime() ?? null);
type Reader = Pick<Database, 'select'>;

/** Кому уходит уведомление о записи: тема «Новости» включена и есть куда доставить. */
const AUDIENCE = sql`
  FROM users u
  LEFT JOIN notification_settings s ON s.user_id = u.id
 WHERE ${ACTIVE_USER} AND coalesce(s.news, true) AND ${REACHABLE}`;

const TEAM_ROW = {
  id: newsPosts.id,
  kind: newsPosts.kind,
  title: newsPosts.title,
  status: newsPosts.status,
  startsAt: newsPosts.startsAt,
  publishedAt: newsPosts.publishedAt,
  createdAt: newsPosts.createdAt,
  notifiedAt: newsPosts.notifiedAt,
};

/** Черновики сверху, потом опубликованные, новые первыми. */
const TEAM_ORDER = [
  sql`CASE WHEN ${newsPosts.status} = 'draft' THEN 0 ELSE 1 END`,
  desc(sql`coalesce(${newsPosts.publishedAt}, ${newsPosts.createdAt})`),
  desc(newsPosts.id),
] as const;

export function createNewsPosts(deps: Deps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const allowed = (actor: NewsActor | null, permission: Parameters<typeof can>[1]) =>
    actor !== null && can(actor.role, permission);

  async function timeZone(reader: Reader = db): Promise<string> {
    const rows = await reader
      .select()
      .from(siteSettings)
      .where(eq(siteSettings.key, 'site.time_zone'));
    return parseSiteSettings(rows)['site.time_zone'];
  }

  async function modules(): Promise<{ news: boolean; live: boolean }> {
    const [news, live] = await Promise.all([moduleOn(db, 'news'), moduleOn(db, 'live')]);
    return { news, live: news && live };
  }

  /**
   * Поля записи: очистить тексты и проверить пределы. Время эфира — по поясу
   * сайта; в прошлом его назначить нельзя, но у уже назначенного эфира (keep)
   * время можно оставить прежним, даже если оно прошло: правят ссылку на запись.
   */
  async function clean(
    input: NewsInput,
    keep: Date | null,
    /** Пояс сайта, если уже прочитан (внутри транзакции — второго соединения не берём). */
    knownZone?: string,
  ): Promise<
    | {
        ok: true;
        title: string;
        body: string;
        link: string | null;
        startsAt: Date | null;
        platform: LivePlatform | null;
      }
    | NewsInvalid
  > {
    const bad = (field: NewsField, reason: NewsInvalid['reason']): NewsInvalid => ({
      ok: false,
      error: 'invalid',
      field,
      reason,
    });
    const title = cleanLine(input.title);
    if (title === '') return bad('title', 'empty');
    if (textLength(title) > NEWS_LIMITS.title) return bad('title', 'too_long');
    const body = cleanMultiline(input.body);
    if (input.kind === 'announcement' && body === '') return bad('body', 'empty');
    if (textLength(body) > NEWS_LIMITS.body) return bad('body', 'too_long');
    const link = cleanLink(input.link);
    if (!link.ok) return bad('link', link.reason);
    if (input.kind === 'announcement') {
      return { ok: true, title, body, link: link.link, startsAt: null, platform: null };
    }
    if (!input.platform || !(LIVE_PLATFORMS as readonly string[]).includes(input.platform)) {
      return bad('platform', 'empty');
    }
    if (!input.startsOn) return bad('startsOn', 'empty');
    if (!isCalendarDate(input.startsOn)) return bad('startsOn', 'bad_date');
    if (!input.startsTime) return bad('startsTime', 'empty');
    if (!isClockTime(input.startsTime)) return bad('startsTime', 'bad_time');
    const zone = knownZone ?? (await timeZone());
    const startsAt = zonedTime(zone, input.startsOn, input.startsTime);
    const unchanged = keep !== null && keep.getTime() === startsAt.getTime();
    if (!unchanged && startsAt.getTime() < now().getTime() - 60_000)
      return bad('startsTime', 'past');
    if (startsAt.getTime() > now().getTime() + NEWS_LIMITS.maxDays * 86_400_000) {
      return bad('startsOn', 'too_far');
    }
    return { ok: true, title, body, link: link.link, startsAt, platform: input.platform };
  }

  /** Модуль записи включён: у эфира — и «Новости», и «Эфиры». */
  const kindOn = (kind: NewsKind, on: { news: boolean; live: boolean }) =>
    kind === 'live' ? on.live : on.news;

  const viewOf = (
    r: {
      id: string;
      kind: NewsKind;
      title: string;
      body: string;
      link: string | null;
      platform: LivePlatform | null;
      startsAt: Date | null;
      publishedAt: Date | null;
    },
    at: Date,
  ): NewsPostView => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    link: r.link,
    platform: r.platform,
    startsAt: r.startsAt,
    publishedAt: r.publishedAt!,
    live: r.startsAt ? liveState(r.startsAt, at) : null,
  });

  const VIEW = {
    id: newsPosts.id,
    kind: newsPosts.kind,
    title: newsPosts.title,
    body: newsPosts.body,
    link: newsPosts.link,
    platform: newsPosts.platform,
    startsAt: newsPosts.startsAt,
    publishedAt: newsPosts.publishedAt,
  };

  /** Опубликованные записи по id, в том же порядке; выключенные модули — пропуск. */
  async function views(ids: readonly string[]): Promise<NewsPostView[]> {
    const unique = [...new Set(ids.flatMap((id) => uuidOf(id) ?? []))];
    if (unique.length === 0) return [];
    const on = await modules();
    if (!on.news) return [];
    const rows = await db
      .select(VIEW)
      .from(newsPosts)
      .where(and(inArray(newsPosts.id, unique), eq(newsPosts.status, 'published')));
    const at = now();
    const byId = new Map(rows.filter((r) => kindOn(r.kind, on)).map((r) => [r.id, viewOf(r, at)]));
    return unique.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * Повтор после обрыва связи: запись с этим ключом уже создана. Та же — отвечаем
   * как в первый раз (второго уведомления нет), другая — говорим, что первая есть.
   */
  async function repeated(
    actor: NewsActor,
    key: string,
    fields: Fields,
    opts: { publish: boolean; notify: boolean },
  ): Promise<
    { ok: true; id: string; recipients: number | null } | AlreadySaved | Fail<'key_taken'> | null
  > {
    const [row] = await db.select().from(newsPosts).where(eq(newsPosts.id, key));
    if (!row) return null;
    if (row.createdBy !== actor.userId) return { ok: false, error: 'key_taken' };
    const published = row.status === 'published';
    const same = sameFields(row, fields);
    if (!same || published !== opts.publish || (row.notifiedAt !== null) !== opts.notify) {
      return { ok: false, error: 'already_saved', id: row.id, published, same };
    }
    return { ok: true, id: row.id, recipients: opts.notify ? await toldTo(db, row.id) : null };
  }

  /** Скольким людям сообщили о записи в последний раз. */
  async function toldTo(reader: Reader, id: string): Promise<number> {
    const [told] = await reader
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'news.notify'), eq(auditLog.entityId, id)))
      .orderBy(desc(auditLog.id))
      .limit(1);
    const n = (told?.after as { recipients?: unknown } | null)?.recipients;
    return typeof n === 'number' ? n : 0;
  }

  /** Опубликовать внутри транзакции; seen — версия, которую видел публикующий. */
  async function publishIn(
    tx: Pick<Database, 'update' | 'select'>,
    actor: NewsActor,
    id: string,
    seen?: Date,
  ): Promise<{ ok: true; changed: boolean } | Fail<'not_found' | 'changed' | 'past'>> {
    const [row] = await tx
      .select({
        status: newsPosts.status,
        updatedAt: newsPosts.updatedAt,
        kind: newsPosts.kind,
        startsAt: newsPosts.startsAt,
      })
      .from(newsPosts)
      .where(eq(newsPosts.id, id))
      .for('update');
    if (!row) return { ok: false, error: 'not_found' };
    // уже на сайте: повторное «Опубликовать» ничего не меняет и в журнал не идёт
    if (row.status === 'published') return { ok: true, changed: false };
    if (seen && row.updatedAt.getTime() !== seen.getTime()) return { ok: false, error: 'changed' };
    // анонс прошедшего эфира на сайт не выходит: время поменяли бы раньше
    if (row.kind === 'live' && row.startsAt && liveState(row.startsAt, now()) === 'past') {
      return { ok: false, error: 'past' };
    }
    await tx
      .update(newsPosts)
      .set({ status: 'published', publishedBy: actor.userId })
      .where(eq(newsPosts.id, id));
    return { ok: true, changed: true };
  }

  /** Поставить уведомления в очередь и записать это в журнал; вернуть, скольким людям. */
  async function queueNotice(
    tx: Pick<Database, 'update' | 'execute' | 'insert'>,
    actor: NewsActor,
    id: string,
  ): Promise<number> {
    await tx
      .update(newsPosts)
      .set({ notifiedBy: actor.userId, notifiedAt: sql`now()` })
      .where(eq(newsPosts.id, id));
    // Текст уведомления база запомнила в отметке (news_posts.notice). Задание,
    // которое ещё в пути, начинается заново: новый текст — в каждый канал и браузер.
    // Обработчик, который держит его сейчас, своё задание уже не найдёт (срок снят).
    await tx.execute(sql`
      INSERT INTO notification_jobs (id, user_id, kind, news_id)
      SELECT gen_random_uuid(), u.id, 'news', ${id}::uuid ${AUDIENCE}
      ON CONFLICT (user_id, news_id) DO UPDATE SET
        email_done = false, push_done = false, pushed_to = '{}', attempts = 0,
        next_attempt_at = now(), lease_until = NULL, created_at = now()`);
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM notification_jobs WHERE news_id = ${id}::uuid`,
    );
    const recipients = Number(rows[0]?.n ?? 0);
    await audit(tx, {
      actorId: actor.userId,
      action: 'news.notify',
      entity: 'news_post',
      entityId: id,
      after: { recipients },
    });
    return recipients;
  }

  return withCleanErrors('news-posts', {
    modules,

    views,

    async get(id: string): Promise<NewsPostView | null> {
      return (await views([id]))[0] ?? null;
    },

    /** Эфиры, которые скоро начнутся или идут сейчас; ближайшие первыми. */
    async upcoming(limit = 5): Promise<NewsPostView[]> {
      const on = await modules();
      if (!on.live) return [];
      const at = now();
      const rows = await db
        .select(VIEW)
        .from(newsPosts)
        .where(
          and(
            eq(newsPosts.status, 'published'),
            eq(newsPosts.kind, 'live'),
            gt(newsPosts.startsAt, new Date(at.getTime() - LIVE_WINDOW_MS)),
          ),
        )
        .orderBy(newsPosts.startsAt, newsPosts.id)
        .limit(limit);
      return rows.map((r) => viewOf(r, at));
    },

    // ── кабинет ───────────────────────────────────────────────────────────────

    async teamList(
      actor: NewsActor,
      opts: { page: number },
    ): Promise<{ items: TeamNewsRow[]; more: boolean } | null> {
      if (!allowed(actor, 'announcement.publish')) return null;
      const page = Math.max(1, Math.floor(opts.page));
      const rows = await db
        .select(TEAM_ROW)
        .from(newsPosts)
        .orderBy(...TEAM_ORDER)
        .limit(TEAM_PAGE_SIZE + 1)
        .offset((page - 1) * TEAM_PAGE_SIZE);
      return { items: rows.slice(0, TEAM_PAGE_SIZE), more: rows.length > TEAM_PAGE_SIZE };
    },

    async teamGet(actor: NewsActor, rawId: string): Promise<TeamNewsPost | null> {
      const id = uuidOf(rawId);
      if (!allowed(actor, 'announcement.publish') || !id) return null;
      const [row] = await db
        .select({
          ...TEAM_ROW,
          body: newsPosts.body,
          link: newsPosts.link,
          platform: newsPosts.platform,
          updatedAt: newsPosts.updatedAt,
          notice: newsPosts.notice,
        })
        .from(newsPosts)
        .where(eq(newsPosts.id, id));
      if (!row) return null;
      const zone = row.startsAt ? await timeZone() : null;
      return {
        id: row.id,
        kind: row.kind,
        title: row.title,
        status: row.status,
        startsAt: row.startsAt,
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        notifiedAt: row.notifiedAt,
        body: row.body,
        link: row.link,
        platform: row.platform,
        startsOn: row.startsAt && zone ? dateIn(zone, row.startsAt) : null,
        startsTime: row.startsAt && zone ? timeIn(zone, row.startsAt) : null,
        live: row.startsAt ? liveState(row.startsAt, now()) : null,
        noticeState: noticeState(row),
        version: row.updatedAt.toISOString(),
      };
    },

    /** Сколько человек получат уведомление, если сообщить сейчас. */
    async audience(actor: NewsActor): Promise<number | null> {
      if (!allowed(actor, 'notify.broadcast')) return null;
      const { rows } = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n ${AUDIENCE}`);
      return Number(rows[0]?.n ?? 0);
    },

    /**
     * Новая запись. publish — сразу на сайт; notify — и сообщить подписчикам
     * (только преподаватель, только вместе с публикацией).
     */
    async create(
      actor: NewsActor,
      input: NewsInput,
      opts: { publish: boolean; notify: boolean; key?: string | undefined },
    ): Promise<
      | { ok: true; id: string; recipients: number | null }
      | NewsInvalid
      | Fail<'forbidden' | 'module_off' | 'past' | 'key_taken'>
      | AlreadySaved
    > {
      if (!allowed(actor, 'announcement.publish')) return { ok: false, error: 'forbidden' };
      if (opts.notify && !(opts.publish && allowed(actor, 'notify.broadcast'))) {
        return { ok: false, error: 'forbidden' };
      }
      if (!kindOn(input.kind, await modules())) return { ok: false, error: 'module_off' };
      const fields = await clean(input, null);
      if (!fields.ok) return fields;
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(newsPosts)
            .values({
              ...(opts.key ? { id: opts.key } : {}),
              kind: input.kind,
              title: fields.title,
              body: fields.body,
              link: fields.link,
              startsAt: fields.startsAt,
              platform: fields.platform,
              createdBy: actor.userId,
            })
            .returning({ id: newsPosts.id });
          const id = row!.id;
          await audit(tx, {
            actorId: actor.userId,
            action: 'news.create',
            entity: 'news_post',
            entityId: id,
          });
          let recipients: number | null = null;
          if (opts.publish) {
            // запись только что создана черновиком: отказать может лишь время эфира
            const published = await publishIn(tx, actor, id);
            if (!published.ok) tx.rollback();
            await audit(tx, {
              actorId: actor.userId,
              action: 'news.publish',
              entity: 'news_post',
              entityId: id,
            });
            if (opts.notify) recipients = await queueNotice(tx, actor, id);
          }
          return { ok: true as const, id, recipients };
        });
      } catch (error) {
        if (error instanceof TransactionRollbackError) return { ok: false, error: 'past' };
        const again =
          opts.key && pgCode(error) === '23505'
            ? await repeated(actor, opts.key, fields, opts)
            : null;
        if (again) return again;
        throw error;
      }
    },

    /**
     * Правка: и черновика, и опубликованной записи (опечатка, новое время эфира,
     * ссылка на запись). publish — сохранить и сразу опубликовать черновик;
     * notify — и сообщить подписчикам о сохранённом тексте (только преподаватель,
     * только вместе с публикацией). Всё в одной транзакции: между публикацией и
     * рассылкой чужая правка не вклинится.
     */
    async update(
      actor: NewsActor,
      rawId: string,
      input: NewsInput,
      /** seen — версия записи, с которой открыли форму: чужую правку не затираем. */
      opts: { publish?: boolean; notify?: boolean; seen?: Date | undefined } = {},
    ): Promise<
      | { ok: true; recipients?: number }
      | NewsInvalid
      | Fail<'forbidden' | 'not_found' | 'module_off' | 'kind' | 'past' | 'changed'>
    > {
      if (!allowed(actor, 'announcement.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      if (opts.notify && !(opts.publish && allowed(actor, 'notify.broadcast'))) {
        return { ok: false, error: 'forbidden' };
      }
      if (!kindOn(input.kind, await modules())) return { ok: false, error: 'module_off' };
      // пояс — до транзакции: внутри неё второе соединение из пула не берём
      const zone = input.kind === 'live' ? await timeZone() : undefined;
      // публикация не удалась — правка тоже не сохраняется: отказ значит «ничего не изменилось»
      let refused: 'past' | 'not_found' | null = null;
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .select({
              kind: newsPosts.kind,
              startsAt: newsPosts.startsAt,
              title: newsPosts.title,
              body: newsPosts.body,
              link: newsPosts.link,
              platform: newsPosts.platform,
              updatedAt: newsPosts.updatedAt,
            })
            .from(newsPosts)
            .where(eq(newsPosts.id, id))
            .for('update');
          if (!row) return { ok: false as const, error: 'not_found' as const };
          if (row.kind !== input.kind) return { ok: false as const, error: 'kind' as const };
          const fields = await clean(input, row.startsAt, zone);
          if (!fields.ok) return fields;
          // тот же текст — не конфликт: так выглядит и повтор после обрыва связи
          if (
            opts.seen &&
            row.updatedAt.getTime() !== opts.seen.getTime() &&
            !sameFields(row, fields)
          ) {
            return { ok: false as const, error: 'changed' as const };
          }
          await tx
            .update(newsPosts)
            .set({
              title: fields.title,
              body: fields.body,
              link: fields.link,
              startsAt: fields.startsAt,
              platform: fields.platform,
            })
            .where(eq(newsPosts.id, id));
          // в журнал — какие поля меняли, без самих текстов
          const changed: string[] = (['title', 'body', 'link', 'platform'] as const).filter(
            (k) => row[k] !== fields[k],
          );
          if ((row.startsAt?.getTime() ?? null) !== (fields.startsAt?.getTime() ?? null)) {
            changed.push('startsAt');
          }
          await audit(tx, {
            actorId: actor.userId,
            action: 'news.update',
            entity: 'news_post',
            entityId: id,
            after: { changed },
          });
          if (opts.publish) {
            const published = await publishIn(tx, actor, id);
            if (!published.ok) {
              refused = published.error === 'past' ? 'past' : 'not_found';
              tx.rollback();
            } else if (published.changed) {
              await audit(tx, {
                actorId: actor.userId,
                action: 'news.publish',
                entity: 'news_post',
                entityId: id,
              });
            }
          }
          if (opts.notify) {
            const [saved] = await tx.select().from(newsPosts).where(eq(newsPosts.id, id));
            // повтор после обрыва связи: об этом тексте уже сообщили, второй раз не шлём
            if (saved && noticeState(saved) === 'current') {
              return { ok: true as const, recipients: await toldTo(tx, id) };
            }
            return { ok: true as const, recipients: await queueNotice(tx, actor, id) };
          }
          return { ok: true as const };
        });
      } catch (error) {
        if (error instanceof TransactionRollbackError && refused) {
          return { ok: false, error: refused };
        }
        throw error;
      }
    },

    /** seen — версия (TeamNewsPost.version), которую видел публикующий. */
    async publish(
      actor: NewsActor,
      rawId: string,
      seen: Date,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'changed' | 'past' | 'module_off'>> {
      if (!allowed(actor, 'announcement.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      const on = await modules();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ kind: newsPosts.kind })
          .from(newsPosts)
          .where(eq(newsPosts.id, id));
        if (!row) return { ok: false as const, error: 'not_found' as const };
        if (!kindOn(row.kind, on)) return { ok: false as const, error: 'module_off' as const };
        const r = await publishIn(tx, actor, id, seen);
        if (!r.ok) return r;
        if (r.changed) {
          await audit(tx, {
            actorId: actor.userId,
            action: 'news.publish',
            entity: 'news_post',
            entityId: id,
          });
        }
        return { ok: true as const };
      });
    },

    async unpublish(
      actor: NewsActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'announcement.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: newsPosts.status })
          .from(newsPosts)
          .where(eq(newsPosts.id, id))
          .for('update');
        if (!row) return { ok: false as const, error: 'not_found' as const };
        if (row.status === 'draft') return { ok: true as const };
        await tx.update(newsPosts).set({ status: 'draft' }).where(eq(newsPosts.id, id));
        // письма и push, которые ещё не ушли, уже не нужны
        await tx.delete(notificationJobs).where(eq(notificationJobs.newsId, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'news.unpublish',
          entity: 'news_post',
          entityId: id,
        });
        return { ok: true as const };
      });
    },

    /**
     * Сообщить подписчикам — только преподаватель и только об опубликованной
     * записи. Ещё раз — если после прошлого уведомления изменили текст, время,
     * площадку или ссылку либо запись снимали с публикации. seen — версия
     * (TeamNewsPost.version), которую он видел: чужая правка без него не разойдётся.
     */
    async notify(
      actor: NewsActor,
      rawId: string,
      seen: Date,
    ): Promise<
      | { ok: true; recipients: number }
      | Fail<'forbidden' | 'not_found' | 'draft' | 'already' | 'past' | 'module_off' | 'changed'>
    > {
      if (!allowed(actor, 'notify.broadcast')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      const on = await modules();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            kind: newsPosts.kind,
            status: newsPosts.status,
            title: newsPosts.title,
            body: newsPosts.body,
            link: newsPosts.link,
            platform: newsPosts.platform,
            startsAt: newsPosts.startsAt,
            notifiedAt: newsPosts.notifiedAt,
            publishedAt: newsPosts.publishedAt,
            updatedAt: newsPosts.updatedAt,
            notice: newsPosts.notice,
          })
          .from(newsPosts)
          .where(eq(newsPosts.id, id))
          .for('update');
        if (!row) return { ok: false as const, error: 'not_found' as const };
        if (!kindOn(row.kind, on)) return { ok: false as const, error: 'module_off' as const };
        if (row.status !== 'published') return { ok: false as const, error: 'draft' as const };
        // ещё раз — если после прошлого уведомления изменили текст или снова опубликовали
        if (noticeState(row) === 'current') {
          return { ok: false as const, error: 'already' as const };
        }
        if (row.updatedAt.getTime() !== seen.getTime()) {
          return { ok: false as const, error: 'changed' as const };
        }
        if (row.startsAt && liveState(row.startsAt, now()) === 'past') {
          return { ok: false as const, error: 'past' as const };
        }
        return { ok: true as const, recipients: await queueNotice(tx, actor, id) };
      });
    },

    async remove(
      actor: NewsActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'announcement.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .delete(newsPosts)
          .where(eq(newsPosts.id, id))
          .returning({ title: newsPosts.title, status: newsPosts.status, kind: newsPosts.kind });
        if (!row) return { ok: false as const, error: 'not_found' as const };
        await audit(tx, {
          actorId: actor.userId,
          action: 'news.delete',
          entity: 'news_post',
          entityId: id,
          before: { title: row.title, status: row.status, kind: row.kind },
        });
        return { ok: true as const };
      });
    },

    /** Черновиков ждут публикации — строка на «Сегодня». */
    async draftCount(actor: NewsActor): Promise<number> {
      if (!allowed(actor, 'announcement.publish')) return 0;
      return db.$count(newsPosts, eq(newsPosts.status, 'draft'));
    },

    /**
     * Для «Сегодня» преподавателя: записи за последнюю неделю, которые
     * опубликовал кто-то другой (помощник, редактор), а подписчикам о них не
     * сообщали. Эфиры — только те, что ещё впереди. Сообщить может только он,
     * остальным — 0. Свои записи без уведомления он оставил так нарочно.
     */
    async unnotifiedCount(actor: NewsActor): Promise<number> {
      if (!allowed(actor, 'notify.broadcast')) return 0;
      const on = await modules();
      if (!on.news) return 0;
      const at = now();
      return db.$count(
        newsPosts,
        and(
          eq(newsPosts.status, 'published'),
          isNull(newsPosts.notifiedAt),
          or(isNull(newsPosts.publishedBy), ne(newsPosts.publishedBy, actor.userId)),
          gt(newsPosts.publishedAt, new Date(at.getTime() - UNNOTIFIED_DAYS * 86_400_000)),
          on.live
            ? or(eq(newsPosts.kind, 'announcement'), gt(newsPosts.startsAt, at))
            : eq(newsPosts.kind, 'announcement'),
        ),
      );
    },
  });
}

export type NewsPosts = ReturnType<typeof createNewsPosts>;
