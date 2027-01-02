import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import type { Locale } from '@it/shared';
import { createRejections, type Mailer } from './mail/mailer';
import { mailBrand, renderMail, type MailBrand } from './mail/templates';
import { pgCode } from './pg-error';
import { openAuthor, type AuthorPrivateKey } from './question-crypto';
import { zonedHour } from '../lib/zone-time';

const {
  questionNotifications,
  questionAuthorLinks,
  questions,
  authIdentities,
  users,
  siteSettings,
} = schema;

/**
 * Письма «на ваш вопрос ответили» (ADR 0018). Это единственное место, где
 * связь «вопрос → автор» открывается: закрытый ключ есть только у этого
 * обработчика (pnpm notify:worker), у сайта его нет.
 *
 * Письма уходят пачкой раз в день (ROUND), в случайном порядке, одно письмо
 * человеку. Иначе время письма — в почтовом сервисе или в «Отправленных»
 * ящика, через который сайт шлёт почту, — выдало бы, на чей вопрос только что
 * ответили.
 *
 * Конверт нужен, пока письмо не ушло: после письма (или если отправить
 * некуда) он удаляется вместе с заданием. В журнал идут только счётчики —
 * ни id, ни адресов, ни текста вопроса.
 */

export const ROUND = {
  /** Час отправки по часовому поясу сайта. */
  hour: 19,
  /** Меньше адресатов — пачка ждёт следующего дня… */
  minRecipients: 3,
  /** …но не дольше этого, от ответа до часа отправки. */
  maxWaitMs: 72 * 3_600_000,
} as const;
/** Повторы после сбоя почты (минуты); после последнего письмо больше не пытаемся отправить. */
export const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720, 1440] as const;
/** На это время задание «занято» обработчиком; если он упал, задание вернётся само. */
const LEASE_MS = 10 * 60_000;
/** Конверт решённого письма не открылся (не тот ключ): повтор через час, конверт не трогаем. */
const KEY_RETRY_MS = 60 * 60_000;
/**
 * Конверт не открывается так долго — ключ потерян или заменён: письмо уже не
 * уйдёт, конверт удаляется. Всё это время кабинет показывает сбой.
 */
export const KEY_GIVE_UP_MS = 14 * 24 * 3_600_000;
/** Сколько последних писем в очереди проверять ключом для кабинета. */
const HEALTH_SAMPLE = 200;

export type NotifyRun = {
  /** Отправлено писем: одно человеку, даже если ответов ему несколько. */
  sent: number;
  /** Отправлять некому или незачем (нет почты, вопрос снова ждёт ответа). */
  skipped: number;
  /** Почта не приняла письмо; будет повтор. */
  retried: number;
  /** Повторы кончились: письмо не отправлено, конверт удалён. */
  dropped: number;
  /** Конверт не открылся закрытым ключом. */
  keyErrors: number;
  /** Ответы ждут пачки: адресатов пока меньше ROUND.minRecipients или писать сейчас некуда. */
  waiting: number;
};

/** Что показать в кабинете. Считается по базе, поэтому переживает перезапуск обработчика. */
export type NotifyHealth = {
  /** Письма в очереди, чьи конверты не открываются этим ключом (из последних HEALTH_SAMPLE). */
  unreadable: number;
  /** Письма, которые почта не приняла и которые ждут повтора. */
  retrying: number;
};

/** Сбой прохода. Наружу — только код ошибки базы: в исходной есть запрос с id и адресами. */
export class NotifyFailure extends Error {
  override readonly name = 'NotifyFailure';
  constructor(readonly code: string | undefined) {
    super(`question notify failed${code ? ` (${code})` : ''}`);
  }
}

/** Последний час отправки (ROUND.hour:00 по времени сайта), не позже at. */
export function lastRound(zone: string, at: Date, hour: number = ROUND.hour): Date {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: zone })
    .format(at)
    .split('-')
    .map(Number) as [number, number, number];
  const today = zonedHour(zone, y, m, d, hour);
  return today.getTime() <= at.getTime() ? today : zonedHour(zone, y, m, d - 1, hour);
}

/** Следующий час отправки: первый после последнего, то есть строго позже at. */
export function nextRound(zone: string, at: Date, hour: number = ROUND.hour): Date {
  // сутки по времени зоны — от 23 до 25 часов: через 25 часов от последнего часа
  // отправки — уже следующий, но ещё не тот, что после него
  return lastRound(zone, new Date(lastRound(zone, at, hour).getTime() + 25 * 3_600_000), hour);
}

/** Случайный порядок (Фишер — Йейтс). */
function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

type Job = { questionId: string; queuedAt: Date };
/** Письмо — на языке получателя. */
type Brand = (locale: Locale) => MailBrand;
/** Чьи письма и какие задания в них: одно письмо человеку. */
type Plan = Array<[userId: string, jobs: Job[]]>;
type Query = Pick<Database, 'select'>;

function group(byUser: Map<string, Job[]>, userId: string, job: Job): void {
  const jobs = byUser.get(userId);
  if (jobs) jobs.push(job);
  else byUser.set(userId, [job]);
}

export function createQuestionNotifier(deps: {
  db: Database;
  privateKey: AuthorPrivateKey;
  mailer: Mailer;
  appUrl: string;
  now?: () => Date;
}) {
  const { db, privateKey, mailer } = deps;
  const now = deps.now ?? (() => new Date());
  const rejections = createRejections();
  const q = questionNotifications;
  /** Задание никто не держит: захвата не было или его срок вышел (обработчик упал). */
  const free = (at: Date) => or(isNull(q.leaseUntil), lt(q.leaseUntil, at));

  /** Автор из конверта; null — конверт не открылся этим ключом. */
  function author(sealed: string, questionId: string): string | null {
    try {
      return openAuthor(privateKey, sealed, questionId);
    } catch {
      return null;
    }
  }

  async function site(): Promise<{ zone: string; brand: Brand }> {
    const settings = parseSiteSettings(await db.select().from(siteSettings));
    return {
      zone: settings['site.time_zone'],
      brand: (locale) => mailBrand(settings, locale),
    };
  }

  /**
   * Задания сделаны или бессмысленны: убрать их и, если нужно, конверты.
   * Только свои (lease): после просрочки задание мог взять другой обработчик.
   */
  async function finish(ids: string[], lease: Date, opts: { dropLink: boolean }): Promise<void> {
    if (ids.length === 0) return;
    await db.transaction(async (tx) => {
      const done = await tx
        .delete(q)
        .where(and(inArray(q.questionId, ids), eq(q.leaseUntil, lease)))
        .returning({ id: q.questionId });
      if (opts.dropLink && done.length > 0) {
        const gone = done.map((d) => d.id);
        await tx.delete(questionAuthorLinks).where(inArray(questionAuthorLinks.questionId, gone));
      }
    });
  }

  /**
   * Почта не приняла письмо: свои задания — на повтор, захват снят. У каждого
   * ответа свой счёт попыток: новый ответ, попавший в письмо вместе с давним,
   * не теряет из-за него свои повторы.
   */
  async function later(
    jobs: Array<{ questionId: string; attempts: number }>,
    lease: Date,
  ): Promise<void> {
    const at = now().getTime();
    const byAttempts = new Map<number, string[]>();
    for (const job of jobs) {
      const attempts = job.attempts + 1;
      byAttempts.set(attempts, [...(byAttempts.get(attempts) ?? []), job.questionId]);
    }
    await db.transaction(async (tx) => {
      for (const [attempts, ids] of byAttempts) {
        await tx
          .update(q)
          .set({
            attempts,
            nextAttemptAt: new Date(at + RETRY_MINUTES[attempts - 1]! * 60_000),
            leaseUntil: null,
          })
          .where(and(inArray(q.questionId, ids), eq(q.leaseUntil, lease)));
      }
    });
  }

  /** Отпустить свои задания без попытки: остановка — следующий запуск возьмёт их сразу. */
  async function unlease(ids: string[], lease: Date): Promise<void> {
    if (ids.length === 0) return;
    await db
      .update(q)
      .set({ leaseUntil: null })
      .where(and(inArray(q.questionId, ids), eq(q.leaseUntil, lease)));
  }

  /** Конверты, которые не открываются слишком долго: письмо уже не уйдёт. */
  async function giveUp(tx: Pick<Database, 'delete'>, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.delete(q).where(inArray(q.questionId, ids));
    await tx.delete(questionAuthorLinks).where(inArray(questionAuthorLinks.questionId, ids));
  }

  /** Подтверждённая почта действующего пользователя; сначала — адрес входа по почте. */
  async function recipient(
    userId: string,
    tx: Query = db,
  ): Promise<{ email: string; locale: Locale } | null> {
    const rows = await tx
      .select({
        email: authIdentities.email,
        provider: authIdentities.provider,
        locale: users.locale,
      })
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(
        and(
          eq(authIdentities.userId, userId),
          isNotNull(authIdentities.email),
          isNotNull(authIdentities.emailVerifiedAt),
          eq(users.status, 'active'),
          isNull(users.deletedAt),
        ),
      )
      .orderBy(asc(authIdentities.createdAt));
    const best = rows.find((r) => r.provider === 'email') ?? rows[0];
    return best?.email ? { email: best.email, locale: best.locale } : null;
  }

  /**
   * Одно письмо человеку обо всех его ответах из jobs; задания заняты до lease.
   * Сначала срок продлевается — с этого момента, а не с начала прохода: письмо
   * в конце большой пачки уходит позже. Не продлилось — задания взял другой
   * обработчик (наш срок вышел) или их убрали; письмо тогда не наше.
   */
  async function deliver(
    userId: string,
    jobs: Job[],
    lease: Date,
    brand: Brand,
    run: NotifyRun,
  ): Promise<void> {
    const mine = new Date(now().getTime() + LEASE_MS);
    const held = await db
      .update(q)
      .set({ leaseUntil: mine })
      .where(
        and(
          inArray(
            q.questionId,
            jobs.map((j) => j.questionId),
          ),
          eq(q.leaseUntil, lease),
        ),
      )
      .returning({ questionId: q.questionId, attempts: q.attempts });
    if (held.length === 0) return;
    // перед письмом — ещё раз, есть ли ответ: вопрос могли отвязать
    const answered = new Set(
      (
        await db
          .select({ id: questions.id })
          .from(questions)
          .where(
            and(
              inArray(
                questions.id,
                held.map((j) => j.questionId),
              ),
              eq(questions.status, 'answered'),
            ),
          )
      ).map((r) => r.id),
    );
    // вопрос снова ждёт ответа: письмо уйдёт, когда ответят, конверт остаётся
    const waiting = held.filter((j) => !answered.has(j.questionId)).map((j) => j.questionId);
    await finish(waiting, mine, { dropLink: false });
    run.skipped += waiting.length;
    const due = held.filter((j) => answered.has(j.questionId));
    if (due.length === 0) return;
    const ids = due.map((j) => j.questionId);
    const to = await recipient(userId);
    if (!to) {
      await finish(ids, mine, { dropLink: true });
      run.skipped += due.length;
      return;
    }
    const mail = renderMail(
      'questionAnswered',
      { link: `${deps.appUrl}/questions/my` },
      brand(to.locale),
    );
    try {
      await mailer.send({ to: to.email, ...mail });
      rejections.accepted();
    } catch (error) {
      // ящика нет — повтор не поможет, и сбоем почты это не считается
      if (rejections.final(error)) {
        await finish(ids, mine, { dropLink: true });
        run.dropped += 1;
        return;
      }
      // задания человека и дальше уходят одним письмом, но попытки у каждого свои
      const spent = due.filter((j) => RETRY_MINUTES[j.attempts] === undefined);
      const again = due.filter((j) => RETRY_MINUTES[j.attempts] !== undefined);
      if (spent.length > 0) {
        await finish(
          spent.map((j) => j.questionId),
          mine,
          { dropLink: true },
        );
        run.dropped += 1;
      }
      if (again.length > 0) {
        await later(again, mine);
        run.retried += 1;
      }
      return;
    }
    await finish(ids, mine, { dropLink: true });
    run.sent += 1;
  }

  /**
   * Письма по очереди, каждое само по себе: ошибка базы на одном не
   * останавливает остальные. Его задания остаются занятыми до срока, потом их
   * возьмёт released(). Первая ошибка — наружу, чтобы обработчик о ней сказал.
   * Остановка — после текущего письма; остальные задания сразу свободны.
   */
  async function deliverAll(
    plan: Plan,
    lease: Date,
    brand: Brand,
    run: NotifyRun,
    stop: () => boolean,
  ): Promise<void> {
    let failed = false;
    let first: unknown;
    for (const [index, [userId, jobs]] of plan.entries()) {
      if (stop()) {
        const rest = plan.slice(index).flatMap(([, left]) => left.map((j) => j.questionId));
        // не вышло — срок захвата истечёт сам
        await unlease(rest, lease).catch(() => undefined);
        break;
      }
      try {
        await deliver(userId, jobs, lease, brand, run);
      } catch (error) {
        if (!failed) [failed, first] = [true, error];
      }
    }
    if (failed) throw first;
  }

  /** Час отправки, для которого этот обработчик уже решил пачку. */
  let decided: number | null = null;

  /**
   * Свежие письма — пачкой. В пачку идут ответы, данные до последнего часа
   * отправки: ответ после 19:00 ждёт следующего вечера. Решает один
   * обработчик за раз (рекомендательная блокировка), иначе двое поделили бы
   * пачку на две маленькие. Решённое письмо отмечено released_at: если
   * обработчик упадёт посреди пачки, остальные письма дошлёт released().
   *
   * Решение — раз в вечер. Позже в тот же вечер новых писем для пачки не
   * бывает, а пересмотр каждые 15 секунд по времени совпадал бы с событиями
   * (кого-то заблокировали — и его письмо тут же выпало из пачки).
   */
  async function round(
    zone: string,
    brand: Brand,
    run: NotifyRun,
    stop: () => boolean,
  ): Promise<void> {
    const at = now();
    const cutoff = lastRound(zone, at);
    if (decided === cutoff.getTime()) return;
    const following = nextRound(zone, cutoff);
    const lease = new Date(at.getTime() + LEASE_MS);
    /** Ожидание до следующей пачки вышло бы за предел. */
    const overdue = (job: Job) => following.getTime() - job.queuedAt.getTime() > ROUND.maxWaitMs;
    const plan = await db.transaction(async (tx): Promise<Plan | null | 'busy'> => {
      const { rows: lock } = await tx.execute<{ ok: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(hashtext('question-notify:round')) AS ok`,
      );
      if (!lock[0]?.ok) return 'busy';
      const fresh = await tx
        .select({
          questionId: q.questionId,
          queuedAt: q.queuedAt,
          status: questions.status,
          sealed: questionAuthorLinks.sealed,
        })
        .from(q)
        .leftJoin(questions, eq(questions.id, q.questionId))
        .leftJoin(questionAuthorLinks, eq(questionAuthorLinks.questionId, q.questionId))
        .where(and(isNull(q.releasedAt), lte(q.nextAttemptAt, cutoff)))
        .for('update', { of: q, skipLocked: true });

      const byUser = new Map<string, Job[]>();
      const idle: string[] = [];
      const broken: Job[] = [];
      for (const row of fresh) {
        // вопрос снова ждёт ответа или конверта нет — писать незачем; конверт
        // (если есть) остаётся: на вопрос ещё ответят
        if (row.status !== 'answered' || !row.sealed) {
          idle.push(row.questionId);
          continue;
        }
        const job = { questionId: row.questionId, queuedAt: row.queuedAt };
        const userId = author(row.sealed, row.questionId);
        if (userId === null) broken.push(job);
        else group(byUser, userId, job);
      }
      if (idle.length > 0) {
        await tx.delete(q).where(inArray(q.questionId, idle));
        run.skipped += idle.length;
      }
      if (broken.length > 0) {
        run.keyErrors += broken.length;
        const old = broken.filter((j) => at.getTime() - j.queuedAt.getTime() > KEY_GIVE_UP_MS);
        await giveUp(
          tx,
          old.map((j) => j.questionId),
        );
        run.dropped += old.length;
        const rest = broken.filter((j) => !old.includes(j)).map((j) => j.questionId);
        // в следующую пачку: раньше письмо всё равно не уйдёт, а к ней ключ,
        // возможно, поправят; ожидание по queued_at не начинается заново
        if (rest.length > 0) {
          await tx.update(q).set({ nextAttemptAt: following }).where(inArray(q.questionId, rest));
        }
      }
      // Кому сейчас отправить некуда (заблокирован, почта не подтверждена), в
      // пачку не считается: иначе писем ушло бы меньше трёх. Его письмо ждёт,
      // пока снова будет куда, но не дольше предела ожидания.
      const reachable = new Map<string, Job[]>();
      const away: Job[] = [];
      for (const [userId, jobs] of byUser) {
        if (await recipient(userId, tx)) reachable.set(userId, jobs);
        else away.push(...jobs);
      }
      const lost = away.filter(overdue);
      await giveUp(
        tx,
        lost.map((j) => j.questionId),
      );
      run.skipped += lost.length;
      run.waiting += away.length - lost.length;
      const ready = [...reachable.values()].flat();
      // меньше трёх адресатов — ждать, но так, чтобы ожидание не вышло за предел:
      // если следующая пачка была бы позже, письмо уходит с этой
      if (ready.length === 0) return null;
      if (reachable.size < ROUND.minRecipients && !ready.some(overdue)) {
        run.waiting += ready.length;
        return null;
      }
      // у этих людей могут ждать повтора прежние письма: их ответы — в это же письмо
      const retries = await tx
        .select({
          questionId: q.questionId,
          queuedAt: q.queuedAt,
          sealed: questionAuthorLinks.sealed,
        })
        .from(q)
        .innerJoin(questionAuthorLinks, eq(questionAuthorLinks.questionId, q.questionId))
        .where(and(isNotNull(q.releasedAt), free(at)))
        .for('update', { of: q, skipLocked: true });
      for (const row of retries) {
        const userId = author(row.sealed, row.questionId);
        if (userId !== null && reachable.has(userId)) {
          group(reachable, userId, { questionId: row.questionId, queuedAt: row.queuedAt });
        }
      }
      await tx
        .update(q)
        .set({
          releasedAt: sql`coalesce(${q.releasedAt}, ${at.toISOString()}::timestamptz)`,
          leaseUntil: lease,
        })
        .where(
          inArray(
            q.questionId,
            [...reachable.values()].flat().map((j) => j.questionId),
          ),
        );
      return shuffled([...reachable]);
    });
    if (plan === 'busy') return;
    decided = cutoff.getTime();
    if (plan) await deliverAll(plan, lease, brand, run, stop);
  }

  /**
   * Решённые письма, чей срок подошёл: повтор после сбоя почты и письма пачки,
   * которую обработчик не доотправил (упал — срок захвата вышел). Человеку —
   * одно письмо обо всех его решённых заданиях, даже если срок подошёл у одного.
   */
  async function released(
    brand: Brand,
    run: NotifyRun,
    limit: number,
    stop: () => boolean,
  ): Promise<void> {
    const at = now();
    const [due] = await db
      .select({ id: q.questionId })
      .from(q)
      .where(and(isNotNull(q.releasedAt), lte(q.nextAttemptAt, at), free(at)))
      .limit(1);
    if (!due) return;
    const lease = new Date(at.getTime() + LEASE_MS);
    const plan = await db.transaction(async (tx): Promise<Plan | null> => {
      const rows = await tx
        .select({
          questionId: q.questionId,
          queuedAt: q.queuedAt,
          nextAttemptAt: q.nextAttemptAt,
          sealed: questionAuthorLinks.sealed,
        })
        .from(q)
        .leftJoin(questionAuthorLinks, eq(questionAuthorLinks.questionId, q.questionId))
        .where(and(isNotNull(q.releasedAt), free(at)))
        .for('update', { of: q, skipLocked: true });
      const byUser = new Map<string, Job[]>();
      const ripe = new Set<string>();
      const orphans: string[] = [];
      const broken: Job[] = [];
      for (const row of rows) {
        const ready = row.nextAttemptAt.getTime() <= at.getTime();
        const job = { questionId: row.questionId, queuedAt: row.queuedAt };
        // конверта нет — писать некому; без срока такое задание подождёт
        if (!row.sealed) {
          if (ready) orphans.push(row.questionId);
          continue;
        }
        const userId = author(row.sealed, row.questionId);
        if (userId === null) {
          if (ready) broken.push(job);
          continue;
        }
        group(byUser, userId, job);
        if (ready) ripe.add(userId);
      }
      if (orphans.length > 0) {
        await tx.delete(q).where(inArray(q.questionId, orphans));
        run.skipped += orphans.length;
      }
      if (broken.length > 0) {
        run.keyErrors += broken.length;
        const old = broken.filter((j) => at.getTime() - j.queuedAt.getTime() > KEY_GIVE_UP_MS);
        await giveUp(
          tx,
          old.map((j) => j.questionId),
        );
        run.dropped += old.length;
        // письмо уже решено: ждём, пока ключ поправят, конверт не трогаем
        const rest = broken.filter((j) => !old.includes(j)).map((j) => j.questionId);
        if (rest.length > 0) {
          await tx
            .update(q)
            .set({ nextAttemptAt: new Date(at.getTime() + KEY_RETRY_MS) })
            .where(inArray(q.questionId, rest));
        }
      }
      // кого взять в этот проход — случайно, не в порядке строк (он близок к порядку ответов)
      const plan: Plan = shuffled([...ripe])
        .slice(0, limit)
        .map((userId) => [userId, byUser.get(userId)!]);
      if (plan.length === 0) return null;
      await tx
        .update(q)
        .set({ leaseUntil: lease })
        .where(
          inArray(
            q.questionId,
            plan.flatMap(([, jobs]) => jobs.map((j) => j.questionId)),
          ),
        );
      return plan;
    });
    if (plan) await deliverAll(plan, lease, brand, run, stop);
  }

  return {
    /**
     * Один проход: пачка, если пора, затем решённые письма, чей срок подошёл
     * (до limit человек). Пачка первая: она забирает в письмо и ждущие повтора
     * ответы тех же людей — одно письмо человеку вместо двух. stop() — пора
     * остановиться: проход заканчивается после текущего письма.
     */
    async runOnce(opts: { limit?: number; stop?: () => boolean } = {}): Promise<NotifyRun> {
      const limit = opts.limit ?? 20;
      const stop = opts.stop ?? (() => false);
      const run: NotifyRun = {
        sent: 0,
        skipped: 0,
        retried: 0,
        dropped: 0,
        keyErrors: 0,
        waiting: 0,
      };
      try {
        const { zone, brand } = await site();
        let failed = false;
        let first: unknown;
        for (const step of [
          () => round(zone, brand, run, stop),
          () => released(brand, run, limit, stop),
        ]) {
          if (stop()) break;
          try {
            await step();
          } catch (error) {
            if (!failed) [failed, first] = [true, error];
          }
        }
        if (failed) throw first;
      } catch (error) {
        throw new NotifyFailure(pgCode(error));
      }
      return run;
    },

    /** Состояние для кабинета: не тот ключ, письма ждут повтора после сбоя почты. */
    async health(): Promise<NotifyHealth> {
      try {
        const sample = await db
          .select({ questionId: q.questionId, sealed: questionAuthorLinks.sealed })
          .from(q)
          .innerJoin(questionAuthorLinks, eq(questionAuthorLinks.questionId, q.questionId))
          .orderBy(desc(q.queuedAt))
          .limit(HEALTH_SAMPLE);
        const [waiting] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(q)
          .where(gt(q.attempts, 0));
        return {
          unreadable: sample.filter((r) => author(r.sealed, r.questionId) === null).length,
          retrying: waiting?.n ?? 0,
        };
      } catch (error) {
        throw new NotifyFailure(pgCode(error));
      }
    },
  };
}

export type QuestionNotifier = ReturnType<typeof createQuestionNotifier>;
