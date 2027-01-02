import { createHmac } from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql, TransactionRollbackError } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import { can, cleanLine, cleanMultiline, textLength, type Role } from '@it/shared';
import { POLL_LIMITS } from '@/lib/poll-limits';
import { dateIn, dayEnd, isCalendarDate } from '@/lib/zone-time';
import { isActiveUser } from './accounts';
import { audit } from './audit';
import { effectiveRole } from './auth/authorize';
import type { SessionUser } from './auth/session';
import { deriveKey } from './crypto';
import { uuidOf } from './ids';
import { moduleOn } from './modules';
import { pgCode } from './pg-error';
import {
  placeColumns,
  placeExists,
  placeKey,
  placeOf,
  publicPlaces,
  samePlace,
  teamPlaces,
  type Place,
  type PlaceRef,
  type TeamPlace,
} from './places';
import { createLimiter } from './rate-limit';
import { withCleanErrors } from './service-failure';
import { firstRepeat, lowerKeys } from './text-keys';

const { polls, pollOptions, pollVotes, siteSettings } = schema;

/**
 * Опросы мнений (ADR 0019).
 *
 * Видят все, голосуют вошедшие (poll.vote). Итоги открытого опроса видны тем,
 * кто уже голосовал, и команде; после завершения — всем. Кто как голосовал, не
 * хранится: голос записан под меткой voterKey, своей в каждом опросе, и ни один
 * метод не отдаёт ни метку, ни список голосующих. Голоса не пишутся в журнал
 * действий — туда попадают только действия команды.
 *
 * Права по матрице (packages/shared/src/permissions.ts): poll.create — teacher,
 * editor, assistant (черновики); poll.publish — teacher и editor. Правила
 * продублированы в базе (миграция 0013).
 */

export { POLL_LIMITS };

/** Голосов (и смен ответа) от одного человека за окно. */
export const VOTE_LIMIT = { max: 20, windowMs: 60_000 } as const;

/** Опросов на странице списка в кабинете. */
export const TEAM_PAGE_SIZE = 20;

export type PollActor = { userId: string; role: Role };

/** Кто действует: член команды без пройденного TOTP — с правами слушателя. */
export const pollActor = (user: SessionUser): PollActor => ({
  userId: user.userId,
  role: effectiveRole(user),
});

/**
 * Метка голосующего: HMAC (ключ выведен из AUTH_SECRET) от id опроса и id
 * пользователя. В каждом опросе своя: голоса одного человека в разных опросах
 * по базе не связать.
 */
export function voterKey(authSecret: string, pollId: string, userId: string): string {
  // uuid — без учёта регистра: «A1…» и «a1…» — один опрос и одна метка
  return createHmac('sha256', deriveKey(authSecret, 'poll-voter'))
    .update(`${pollId.toLowerCase()}:${userId.toLowerCase()}`, 'utf8')
    .digest('base64url');
}

export type PollInput = {
  question: string;
  options: readonly string[];
  multiple: boolean;
  place: PlaceRef | null;
  /** Последний день голосования (ГГГГ-ММ-ДД по времени сайта); null — пока не завершат. */
  closesOn: string | null;
};

export type PollField = 'question' | 'options' | 'place' | 'closesOn';
export type PollInvalid = {
  ok: false;
  error: 'invalid';
  field: PollField;
  /** Номер варианта с ошибкой (с нуля), если она в одном варианте. */
  option?: number;
  reason:
    | 'empty'
    | 'too_long'
    | 'too_few'
    | 'too_many'
    | 'duplicate'
    | 'past'
    | 'too_far'
    | 'bad_date'
    | 'not_found';
};

type Fail<E extends string> = { ok: false; error: E };
/** Первая отправка формы дошла, а потом в ней что-то поменяли: опрос id уже есть. */
type AlreadySaved = {
  ok: false;
  error: 'already_saved';
  id: string;
  /** Сохранённое уже опубликовано. */
  published: boolean;
  /** Текст тот же, отличается только «черновик или опубликовать». */
  same: boolean;
};

export type PollView = {
  id: string;
  question: string;
  multiple: boolean;
  /** Голосовать можно сейчас. */
  open: boolean;
  closesAt: Date | null;
  publishedAt: Date;
  voters: number;
  /** Итоги видны: человек голосовал, опрос завершён или смотрит команда. */
  results: boolean;
  /** votes — null, пока итоги скрыты. */
  options: Array<{ id: string; text: string; votes: number | null }>;
  /** Что выбрал этот человек; null — не голосовал. */
  mine: string[] | null;
  /** Урок или плейлист опроса, если слушатель его видит. */
  place: Place | null;
};

export type VoteResult =
  | { ok: true; poll: PollView }
  | { ok: false; error: 'forbidden' | 'module_off' | 'not_found' | 'closed' | 'bad_choice' }
  | { ok: false; error: 'too_many'; retryAfterSec: number };

export type TeamPollStatus = 'draft' | 'open' | 'closed';

export type TeamPollRow = {
  id: string;
  question: string;
  status: TeamPollStatus;
  voters: number;
  publishedAt: Date | null;
  createdAt: Date;
};

export type TeamPoll = {
  id: string;
  question: string;
  multiple: boolean;
  status: TeamPollStatus;
  closesAt: Date | null;
  /** Последний день голосования по времени сайта — для формы. */
  closesOn: string | null;
  voters: number;
  publishedAt: Date | null;
  createdAt: Date;
  place: TeamPlace | null;
  /** Итоги — всегда, без голосующих. */
  options: Array<{ id: string; text: string; votes: number }>;
  /** Версия (время последней правки): публикуют ту, что видели (ADR 0019). */
  version: string;
};

type Reader = Pick<Database, 'select' | 'execute'>;

type Deps = {
  db: Database;
  /** AUTH_SECRET: из него выводится ключ метки голосующего. */
  authSecret: string;
  now?: () => Date;
};

/** Опрос открыт по часам базы: тот же расчёт, что у триггера poll_votes_guard. */
const isOpen = sql<boolean>`(${polls.status} = 'published' AND (${polls.closesAt} IS NULL OR ${polls.closesAt} > now()))`;

/** Строка списка в кабинете. */
const TEAM_ROW = {
  id: polls.id,
  question: polls.question,
  status: polls.status,
  open: isOpen,
  voters: polls.voters,
  publishedAt: polls.publishedAt,
  createdAt: polls.createdAt,
};
/** Черновики сверху, потом открытые и завершённые, новые первыми. */
const TEAM_ORDER = [
  sql`CASE WHEN ${polls.status} = 'draft' THEN 0 WHEN ${isOpen} THEN 1 ELSE 2 END`,
  desc(sql`coalesce(${polls.publishedAt}, ${polls.createdAt})`),
  desc(polls.id),
] as const;

export function createPolls(deps: Deps) {
  const { db, authSecret } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createLimiter(VOTE_LIMIT.max, VOTE_LIMIT.windowMs, () => now().getTime());
  const allowed = (actor: PollActor | null, permission: Parameters<typeof can>[1]) =>
    actor !== null && can(actor.role, permission);
  const keyOf = (pollId: string, userId: string) => voterKey(authSecret, pollId, userId);

  async function timeZone(): Promise<string> {
    const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, 'site.time_zone'));
    return parseSiteSettings(rows)['site.time_zone'];
  }

  /**
   * Поля черновика: очистить тексты и проверить пределы. current — место, к
   * которому опрос уже привязан: его можно оставить, даже если урок в корзине.
   */
  async function clean(
    reader: Reader,
    input: PollInput,
    current: PlaceRef | null,
    /** Пояс сайта прочитан заранее: внутри транзакции второе соединение из пула не берём. */
    zone: string,
  ): Promise<
    { ok: true; question: string; options: string[]; closesAt: Date | null } | PollInvalid
  > {
    const bad = (
      field: PollField,
      reason: PollInvalid['reason'],
      option?: number,
    ): PollInvalid => ({
      ok: false,
      error: 'invalid',
      field,
      ...(option === undefined ? {} : { option }),
      reason,
    });
    const question = cleanMultiline(input.question);
    if (question === '') return bad('question', 'empty');
    if (textLength(question) > POLL_LIMITS.question) return bad('question', 'too_long');
    const options = input.options.map(cleanLine);
    if (options.length < POLL_LIMITS.minOptions) return bad('options', 'too_few');
    if (options.length > POLL_LIMITS.maxOptions) return bad('options', 'too_many');
    const empty = options.findIndex((o) => o === '');
    if (empty >= 0) return bad('options', 'empty', empty);
    const long = options.findIndex((o) => textLength(o) > POLL_LIMITS.option);
    if (long >= 0) return bad('options', 'too_long', long);
    // совпадение — как у уникального индекса в базе; из двух — второй вариант
    const twin = firstRepeat(await lowerKeys(reader, options));
    if (twin >= 0) return bad('options', 'duplicate', twin);
    if (
      input.place &&
      !samePlace(input.place, current) &&
      !(await placeExists(reader, input.place))
    ) {
      return bad('place', 'not_found');
    }
    const deadline = closesAtFor(input.closesOn, zone);
    if (!deadline.ok) return deadline;
    return { ok: true, question, options, closesAt: deadline.closesAt };
  }

  /**
   * Последний день голосования → момент завершения: полночь после него по
   * времени сайта. Не раньше сегодняшнего дня и не дальше года.
   */
  function closesAtFor(
    closesOn: string | null,
    zone: string,
  ): { ok: true; closesAt: Date | null } | PollInvalid {
    if (closesOn === null) return { ok: true, closesAt: null };
    const bad = (reason: PollInvalid['reason']): PollInvalid => ({
      ok: false,
      error: 'invalid',
      field: 'closesOn',
      reason,
    });
    if (!isCalendarDate(closesOn)) return bad('bad_date');
    const today = dateIn(zone, now());
    const last = dateIn(zone, new Date(now().getTime() + POLL_LIMITS.maxDays * 86_400_000));
    if (closesOn < today) return bad('past');
    if (closesOn > last) return bad('too_far');
    return { ok: true, closesAt: dayEnd(zone, closesOn) };
  }

  /** Опрос как записан: сверить повтор запроса и чужую правку. lock — до конца транзакции. */
  async function stored(reader: Reader, id: string, lock = false) {
    const query = reader
      .select({
        id: polls.id,
        status: polls.status,
        question: polls.question,
        multiple: polls.multiple,
        closesAt: polls.closesAt,
        contentItemId: polls.contentItemId,
        collectionId: polls.collectionId,
        createdBy: polls.createdBy,
        updatedAt: polls.updatedAt,
      })
      .from(polls)
      .where(eq(polls.id, id));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) return null;
    const options = await reader
      .select({ text: pollOptions.text })
      .from(pollOptions)
      .where(eq(pollOptions.pollId, id))
      .orderBy(asc(pollOptions.position));
    return { ...row, options: options.map((o) => o.text) };
  }

  const sameContent = (
    row: NonNullable<Awaited<ReturnType<typeof stored>>>,
    fields: { question: string; options: string[]; closesAt: Date | null },
    input: PollInput,
  ) =>
    row.question === fields.question &&
    row.multiple === input.multiple &&
    (row.closesAt?.getTime() ?? null) === (fields.closesAt?.getTime() ?? null) &&
    (samePlace(placeOf(row), input.place) || (placeOf(row) === null && input.place === null)) &&
    row.options.length === fields.options.length &&
    row.options.every((o, i) => o === fields.options[i]);

  async function writeOptions(
    tx: Pick<Database, 'insert'>,
    pollId: string,
    options: readonly string[],
  ) {
    await tx
      .insert(pollOptions)
      .values(options.map((text, position) => ({ pollId, position, text })));
  }

  /**
   * Опубликовать внутри транзакции. seen — версия, которую видел публикующий:
   * черновик успели изменить — не публикуем (changed). Срок уже прошёл по часам
   * базы — тоже нет.
   */
  async function publishIn(
    tx: Pick<Database, 'update' | 'select'>,
    actor: PollActor,
    id: string,
    seen?: Date,
  ): Promise<{ ok: true } | Fail<'not_found' | 'closes_past' | 'changed'>> {
    const [row] = await tx
      .select({
        status: polls.status,
        updatedAt: polls.updatedAt,
        past: sql<boolean>`(${polls.closesAt} IS NOT NULL AND ${polls.closesAt} <= now())`,
      })
      .from(polls)
      .where(eq(polls.id, id))
      .for('update');
    if (!row) return { ok: false, error: 'not_found' };
    if (row.status === 'published') return { ok: true };
    if (seen && row.updatedAt.getTime() !== seen.getTime()) return { ok: false, error: 'changed' };
    if (row.past) return { ok: false, error: 'closes_past' };
    await tx
      .update(polls)
      .set({ status: 'published', publishedBy: actor.userId })
      .where(eq(polls.id, id));
    return { ok: true };
  }

  /**
   * Опросы для слушателя по id, в том же порядке; черновики и неизвестные id
   * пропускаются. Итоги — только там, где их можно показать этому человеку.
   */
  async function views(actor: PollActor | null, ids: readonly string[]): Promise<PollView[]> {
    const unique = [...new Set(ids.flatMap((id) => uuidOf(id) ?? []))];
    if (unique.length === 0 || !(await moduleOn(db, 'polls'))) return [];
    const rows = await db
      .select({
        id: polls.id,
        question: polls.question,
        multiple: polls.multiple,
        closesAt: polls.closesAt,
        publishedAt: polls.publishedAt,
        voters: polls.voters,
        contentItemId: polls.contentItemId,
        collectionId: polls.collectionId,
        open: isOpen,
      })
      .from(polls)
      .where(and(inArray(polls.id, unique), eq(polls.status, 'published')));
    if (rows.length === 0) return [];
    const found = rows.map((r) => r.id);
    const [options, mine, places] = await Promise.all([
      db
        .select({ id: pollOptions.id, pollId: pollOptions.pollId, text: pollOptions.text })
        .from(pollOptions)
        .where(inArray(pollOptions.pollId, found))
        .orderBy(asc(pollOptions.pollId), asc(pollOptions.position)),
      actor
        ? db
            .select({ pollId: pollVotes.pollId, optionIds: pollVotes.optionIds })
            .from(pollVotes)
            .where(
              or(
                ...found.map((pollId) =>
                  and(
                    eq(pollVotes.pollId, pollId),
                    eq(pollVotes.voter, keyOf(pollId, actor.userId)),
                  ),
                ),
              ),
            )
        : [],
      publicPlaces(
        db,
        rows.flatMap((r) => placeOf(r) ?? []),
      ),
    ]);
    const myChoice = new Map(mine.map((m) => [m.pollId, m.optionIds]));
    const team = allowed(actor, 'poll.create');
    const shown = rows.filter((r) => team || !r.open || myChoice.has(r.id)).map((r) => r.id);
    const counts = await tally(shown);
    const byPoll = new Map<string, Array<{ id: string; text: string }>>();
    for (const o of options) byPoll.set(o.pollId, [...(byPoll.get(o.pollId) ?? []), o]);
    const visible = new Set(shown);
    const out = new Map<string, PollView>();
    for (const r of rows) {
      const results = visible.has(r.id);
      const ref = placeOf(r);
      out.set(r.id, {
        id: r.id,
        question: r.question,
        multiple: r.multiple,
        open: r.open,
        closesAt: r.closesAt,
        publishedAt: r.publishedAt!,
        voters: r.voters,
        results,
        options: (byPoll.get(r.id) ?? []).map((o) => ({
          id: o.id,
          text: o.text,
          votes: results ? (counts.get(o.id) ?? 0) : null,
        })),
        mine: myChoice.get(r.id) ?? null,
        place: ref ? (places.get(placeKey(ref)) ?? null) : null,
      });
    }
    return unique.flatMap((id) => out.get(id) ?? []);
  }

  /** Голосов за каждый вариант. */
  async function tally(pollIds: readonly string[]): Promise<Map<string, number>> {
    if (pollIds.length === 0) return new Map();
    const { rows } = await db.execute<{ option_id: string; n: number }>(sql`
      SELECT o AS option_id, count(*)::int AS n
        FROM ${pollVotes} v, unnest(v.option_ids) AS o
       WHERE v.poll_id IN (${sql.join(
         pollIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       GROUP BY o`);
    return new Map(rows.map((r) => [r.option_id, Number(r.n)]));
  }

  async function ids(where: ReturnType<typeof and>, limit = 50): Promise<string[]> {
    const rows = await db
      .select({ id: polls.id })
      .from(polls)
      .where(where)
      .orderBy(desc(polls.publishedAt), desc(polls.id))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  const statusOf = (r: { status: 'draft' | 'published'; open: boolean }): TeamPollStatus =>
    r.status === 'draft' ? 'draft' : r.open ? 'open' : 'closed';
  const teamRow = (r: {
    id: string;
    question: string;
    status: 'draft' | 'published';
    open: boolean;
    voters: number;
    publishedAt: Date | null;
    createdAt: Date;
  }): TeamPollRow => ({
    id: r.id,
    question: r.question,
    status: statusOf(r),
    voters: r.voters,
    publishedAt: r.publishedAt,
    createdAt: r.createdAt,
  });

  return withCleanErrors('polls', {
    moduleOn: () => moduleOn(db, 'polls'),

    views,

    async get(actor: PollActor | null, id: string): Promise<PollView | null> {
      return (await views(actor, [id]))[0] ?? null;
    },

    /** Открытые опросы — их «Новости» закрепляют сверху; новые первыми. */
    async open(actor: PollActor | null, limit = 10): Promise<PollView[]> {
      if (!(await moduleOn(db, 'polls'))) return [];
      return views(actor, await ids(and(isOpen), limit));
    },

    /** Опубликованные опросы урока или плейлиста. */
    async attached(actor: PollActor | null, place: PlaceRef): Promise<PollView[]> {
      const placeId = uuidOf(place.id);
      if (!placeId || !(await moduleOn(db, 'polls'))) return [];
      const column = place.kind === 'lesson' ? polls.contentItemId : polls.collectionId;
      return views(actor, await ids(and(eq(polls.status, 'published'), eq(column, placeId))));
    },

    /**
     * Голос или новый выбор. Голос пишется под меткой опроса; метка, id и время
     * голоса не уходят ни в ответ, ни в журнал.
     */
    async vote(
      actor: PollActor | null,
      rawId: string,
      optionIds: readonly string[],
    ): Promise<VoteResult> {
      if (!actor || !allowed(actor, 'poll.vote')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      // пауза — до работы с базой: неверные запросы тоже считаются
      const wait = limiter.take(actor.userId);
      if (wait !== true) return { ok: false, error: 'too_many', retryAfterSec: wait };
      if (!(await moduleOn(db, 'polls'))) return { ok: false, error: 'module_off' };
      if (!(await isActiveUser(db, actor.userId))) return { ok: false, error: 'forbidden' };
      const [poll] = await db
        .select({ id: polls.id, multiple: polls.multiple, open: isOpen, status: polls.status })
        .from(polls)
        .where(eq(polls.id, id));
      if (!poll || poll.status !== 'published') return { ok: false, error: 'not_found' };
      if (!poll.open) return { ok: false, error: 'closed' };
      // дальше — id из базы: метка голосующего строится только из него
      const pollId = poll.id;
      const options = await db
        .select({ id: pollOptions.id })
        .from(pollOptions)
        .where(eq(pollOptions.pollId, pollId));
      const known = new Set(options.map((o) => o.id));
      const picked = optionIds.map((o) => o.toLowerCase());
      const choice = [...new Set(picked)];
      if (
        choice.length === 0 ||
        choice.length !== picked.length ||
        choice.some((o) => !known.has(o)) ||
        (!poll.multiple && choice.length !== 1)
      ) {
        return { ok: false, error: 'bad_choice' };
      }
      const voter = keyOf(pollId, actor.userId);
      const write = () =>
        db.transaction(async (tx) => {
          // сначала опрос, потом голос — в том же порядке, что и удаление: иначе
          // голос и удаление ждали бы друг друга (deadlock)
          await tx
            .select({ id: polls.id })
            .from(polls)
            .where(eq(polls.id, pollId))
            .for('no key update');
          const [mine] = await tx
            .select({ voter: pollVotes.voter })
            .from(pollVotes)
            .where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.voter, voter)))
            .for('update');
          if (mine) {
            await tx
              .update(pollVotes)
              .set({ optionIds: choice })
              .where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.voter, voter)));
          } else {
            await tx.insert(pollVotes).values({ pollId, voter, optionIds: choice });
          }
        });
      /** Записать; опрос завершили, сняли или удалили, пока человек выбирал, — отказ. */
      const save = async (): Promise<'ok' | 'closed' | 'gone'> => {
        try {
          await write();
          return 'ok';
        } catch (error) {
          const code = pgCode(error);
          if (code === '23514') return 'closed'; // правило триггера
          if (code === '23503') return 'gone'; // опрос удалили
          throw error;
        }
      };
      let saved: 'ok' | 'closed' | 'gone';
      try {
        saved = await save();
      } catch (error) {
        // два нажатия разом: первое записало голос, второе меняет выбор
        if (pgCode(error) !== '23505') throw error;
        saved = await save();
      }
      if (saved === 'closed') return { ok: false, error: 'closed' };
      if (saved === 'gone') return { ok: false, error: 'not_found' };
      const [view] = await views(actor, [pollId]);
      return view ? { ok: true, poll: view } : { ok: false, error: 'not_found' };
    },

    // ── кабинет ───────────────────────────────────────────────────────────────

    async teamList(
      actor: PollActor,
      opts: { page: number },
    ): Promise<{ items: TeamPollRow[]; more: boolean } | null> {
      if (!allowed(actor, 'poll.create')) return null;
      const page = Math.max(1, Math.floor(opts.page));
      const rows = await db
        .select(TEAM_ROW)
        .from(polls)
        .orderBy(...TEAM_ORDER)
        .limit(TEAM_PAGE_SIZE + 1)
        .offset((page - 1) * TEAM_PAGE_SIZE);
      return {
        items: rows.slice(0, TEAM_PAGE_SIZE).map(teamRow),
        more: rows.length > TEAM_PAGE_SIZE,
      };
    },

    /**
     * Опросы урока или плейлиста в кабинете — и черновики, и завершённые: первые
     * TEAM_PAGE_SIZE и сколько их всего.
     */
    async teamAttached(
      actor: PollActor,
      place: PlaceRef,
    ): Promise<{ items: TeamPollRow[]; total: number } | null> {
      if (!allowed(actor, 'poll.create')) return null;
      const placeId = uuidOf(place.id);
      if (!placeId) return { items: [], total: 0 };
      const column = place.kind === 'lesson' ? polls.contentItemId : polls.collectionId;
      const [rows, total] = await Promise.all([
        db
          .select(TEAM_ROW)
          .from(polls)
          .where(eq(column, placeId))
          .orderBy(...TEAM_ORDER)
          .limit(TEAM_PAGE_SIZE),
        db.$count(polls, eq(column, placeId)),
      ]);
      return { items: rows.map(teamRow), total };
    },

    async teamGet(actor: PollActor, rawId: string): Promise<TeamPoll | null> {
      const id = uuidOf(rawId);
      if (!allowed(actor, 'poll.create') || !id) return null;
      const [row] = await db
        .select({
          id: polls.id,
          question: polls.question,
          multiple: polls.multiple,
          status: polls.status,
          open: isOpen,
          closesAt: polls.closesAt,
          voters: polls.voters,
          publishedAt: polls.publishedAt,
          createdAt: polls.createdAt,
          updatedAt: polls.updatedAt,
          contentItemId: polls.contentItemId,
          collectionId: polls.collectionId,
        })
        .from(polls)
        .where(eq(polls.id, id));
      if (!row) return null;
      const [options, counts, zone] = await Promise.all([
        db
          .select({ id: pollOptions.id, text: pollOptions.text })
          .from(pollOptions)
          .where(eq(pollOptions.pollId, id))
          .orderBy(asc(pollOptions.position)),
        tally([id]),
        timeZone(),
      ]);
      const ref = placeOf(row);
      const place = ref
        ? ((await teamPlaces(db, [ref], { withTrash: true })).get(placeKey(ref)) ?? null)
        : null;
      return {
        id: row.id,
        question: row.question,
        multiple: row.multiple,
        status: statusOf(row),
        closesAt: row.closesAt,
        // срок — полночь после последнего дня: сам день — на миллисекунду раньше
        closesOn: row.closesAt ? dateIn(zone, new Date(row.closesAt.getTime() - 1)) : null,
        voters: row.voters,
        publishedAt: row.publishedAt,
        createdAt: row.createdAt,
        place,
        options: options.map((o) => ({ ...o, votes: counts.get(o.id) ?? 0 })),
        version: row.updatedAt.toISOString(),
      };
    },

    async create(
      actor: PollActor,
      input: PollInput,
      opts: { publish: boolean; key?: string | undefined },
    ): Promise<
      | { ok: true; id: string }
      | PollInvalid
      | Fail<'forbidden' | 'closes_past' | 'key_taken'>
      | AlreadySaved
    > {
      if (!allowed(actor, 'poll.create')) return { ok: false, error: 'forbidden' };
      if (opts.publish && !allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const fields = await clean(db, input, null, await timeZone());
      if (!fields.ok) return fields;
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(polls)
            .values({
              ...(opts.key ? { id: opts.key } : {}),
              question: fields.question,
              multiple: input.multiple,
              closesAt: fields.closesAt,
              createdBy: actor.userId,
              ...placeColumns(input.place),
            })
            .returning({ id: polls.id });
          const id = row!.id;
          await writeOptions(tx, id, fields.options);
          await audit(tx, {
            actorId: actor.userId,
            action: 'poll.create',
            entity: 'poll',
            entityId: id,
          });
          if (opts.publish) {
            // срок прошёл за долю секунды между проверкой и записью (полночь) — отказ целиком
            if (!(await publishIn(tx, actor, id)).ok) tx.rollback();
            await audit(tx, {
              actorId: actor.userId,
              action: 'poll.publish',
              entity: 'poll',
              entityId: id,
            });
          }
          return { ok: true as const, id };
        });
      } catch (error) {
        if (error instanceof TransactionRollbackError) return { ok: false, error: 'closes_past' };
        // повтор после обрыва связи: опрос с этим ключом уже создан
        const saved = opts.key && pgCode(error) === '23505' ? await stored(db, opts.key) : null;
        if (!saved) throw error;
        if (saved.createdBy !== actor.userId) return { ok: false, error: 'key_taken' };
        const published = saved.status === 'published';
        const same = sameContent(saved, fields, input);
        return same && published === opts.publish
          ? { ok: true, id: saved.id }
          : { ok: false, error: 'already_saved', id: saved.id, published, same };
      }
    },

    /**
     * Правка черновика целиком. Опубликованный опрос не меняется (правило базы).
     * publish — сохранить и сразу опубликовать в той же транзакции: публикуется
     * ровно то, что сохранил публикующий.
     */
    async update(
      actor: PollActor,
      rawId: string,
      input: PollInput,
      /** seen — версия черновика, с которой открыли форму: чужую правку не затираем. */
      opts: { publish?: boolean; seen?: Date | undefined } = {},
    ): Promise<
      | { ok: true }
      | PollInvalid
      | Fail<'forbidden' | 'not_found' | 'published' | 'closes_past' | 'changed'>
    > {
      if (!allowed(actor, 'poll.create')) return { ok: false, error: 'forbidden' };
      if (opts.publish && !allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      const zone = await timeZone();
      try {
        return await db.transaction(async (tx) => {
          const row = await stored(tx, id, true);
          if (!row) return { ok: false as const, error: 'not_found' as const };
          const fields = await clean(tx, input, placeOf(row), zone);
          const same = fields.ok && sameContent(row, fields, input);
          if (row.status !== 'draft') {
            // повтор после обрыва связи: ровно это уже сохранено и опубликовано
            return same && opts.publish && opts.seen
              ? { ok: true as const }
              : { ok: false as const, error: 'published' as const };
          }
          if (!fields.ok) return fields;
          // тот же текст — не конфликт: так выглядит и повтор после обрыва связи
          if (!same && opts.seen && row.updatedAt.getTime() !== opts.seen.getTime()) {
            return { ok: false as const, error: 'changed' as const };
          }
          await tx
            .update(polls)
            .set({
              question: fields.question,
              multiple: input.multiple,
              closesAt: fields.closesAt,
              ...placeColumns(input.place),
            })
            .where(eq(polls.id, id));
          // голосов у черновика нет: варианты проще записать заново
          await tx.delete(pollOptions).where(eq(pollOptions.pollId, id));
          await writeOptions(tx, id, fields.options);
          await audit(tx, {
            actorId: actor.userId,
            action: 'poll.update',
            entity: 'poll',
            entityId: id,
          });
          if (opts.publish) {
            // срок прошёл за долю секунды (полночь) — отказ целиком, черновик как был
            if (!(await publishIn(tx, actor, id)).ok) tx.rollback();
            await audit(tx, {
              actorId: actor.userId,
              action: 'poll.publish',
              entity: 'poll',
              entityId: id,
            });
          }
          return { ok: true as const };
        });
      } catch (error) {
        if (error instanceof TransactionRollbackError) return { ok: false, error: 'closes_past' };
        throw error;
      }
    },

    /** seen — версия черновика (TeamPoll.version), которую видел публикующий. */
    async publish(
      actor: PollActor,
      rawId: string,
      seen: Date,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'closes_past' | 'changed'>> {
      if (!allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const r = await publishIn(tx, actor, id, seen);
        if (r.ok) {
          await audit(tx, {
            actorId: actor.userId,
            action: 'poll.publish',
            entity: 'poll',
            entityId: id,
          });
        }
        return r;
      });
    },

    /** Обратно в черновики — только пока никто не голосовал. */
    async unpublish(
      actor: PollActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found' | 'has_votes'>> {
      if (!allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .select({ status: polls.status, voters: polls.voters })
            .from(polls)
            .where(eq(polls.id, id))
            .for('update');
          if (!row) return { ok: false as const, error: 'not_found' as const };
          if (row.voters > 0) return { ok: false as const, error: 'has_votes' as const };
          if (row.status === 'draft') return { ok: true as const };
          await tx.update(polls).set({ status: 'draft' }).where(eq(polls.id, id));
          await audit(tx, {
            actorId: actor.userId,
            action: 'poll.unpublish',
            entity: 'poll',
            entityId: id,
          });
          return { ok: true as const };
        });
      } catch (error) {
        // голос пришёл, пока снимали (правило базы)
        if (pgCode(error) === '23514') return { ok: false, error: 'has_votes' };
        throw error;
      }
    },

    /** Завершить голосование сейчас. */
    async close(
      actor: PollActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(polls)
          .set({ closesAt: sql`now()` })
          .where(and(eq(polls.id, id), isOpen))
          .returning({ id: polls.id });
        if (!row) {
          // уже завершён — готово; черновик завершать нечего
          const [poll] = await tx
            .select({ status: polls.status })
            .from(polls)
            .where(eq(polls.id, id));
          return poll?.status === 'published'
            ? { ok: true as const }
            : { ok: false as const, error: 'not_found' as const };
        }
        await audit(tx, {
          actorId: actor.userId,
          action: 'poll.close',
          entity: 'poll',
          entityId: id,
        });
        return { ok: true as const };
      });
    },

    /**
     * Новый срок: у открытого опроса — другой последний день (или без срока),
     * у завершённого — открыть снова.
     */
    async reopen(
      actor: PollActor,
      rawId: string,
      closesOn: string | null,
      /** Шло ли голосование, когда человек смотрел: завершённое соседом само не откроется. */
      seenOpen: boolean,
    ): Promise<{ ok: true } | PollInvalid | Fail<'forbidden' | 'not_found' | 'changed'>> {
      if (!allowed(actor, 'poll.publish')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      const deadline = closesAtFor(closesOn, await timeZone());
      if (!deadline.ok) return deadline;
      return db.transaction(async (tx) => {
        const [before] = await tx
          .select({ status: polls.status, open: isOpen })
          .from(polls)
          .where(eq(polls.id, id))
          .for('update');
        if (before?.status !== 'published')
          return { ok: false as const, error: 'not_found' as const };
        if (before.open !== seenOpen) return { ok: false as const, error: 'changed' as const };
        await tx.update(polls).set({ closesAt: deadline.closesAt }).where(eq(polls.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: before.open ? 'poll.deadline' : 'poll.reopen',
          entity: 'poll',
          entityId: id,
        });
        return { ok: true as const };
      });
    },

    /** Удалить с голосами. Черновик — тот, кто создаёт опросы; опубликованный — кто публикует. */
    async remove(
      actor: PollActor,
      rawId: string,
    ): Promise<{ ok: true } | Fail<'forbidden' | 'not_found'>> {
      if (!allowed(actor, 'poll.create')) return { ok: false, error: 'forbidden' };
      const id = uuidOf(rawId);
      if (!id) return { ok: false, error: 'not_found' };
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: polls.status, question: polls.question })
          .from(polls)
          .where(eq(polls.id, id))
          .for('update');
        if (!row) return { ok: false as const, error: 'not_found' as const };
        if (row.status !== 'draft' && !allowed(actor, 'poll.publish')) {
          return { ok: false as const, error: 'forbidden' as const };
        }
        await tx.delete(polls).where(eq(polls.id, id));
        await audit(tx, {
          actorId: actor.userId,
          action: 'poll.delete',
          entity: 'poll',
          entityId: id,
          before: { question: row.question, status: row.status },
        });
        return { ok: true as const };
      });
    },

    /** Черновиков ждут публикации — строка на «Сегодня» у того, кто публикует. */
    async draftCount(actor: PollActor): Promise<number> {
      if (!allowed(actor, 'poll.publish')) return 0;
      return db.$count(polls, eq(polls.status, 'draft'));
    },
  });
}

export type Polls = ReturnType<typeof createPolls>;
