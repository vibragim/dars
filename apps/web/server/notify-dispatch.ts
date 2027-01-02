import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { parseSiteSettings, schema, type Database } from '@it/db';
import { pickText, type Locale, type LocalizedText } from '@it/shared';
import { liveState } from '../lib/news-limits';
import { reviewPlan } from '../lib/review';
import { liveWhen } from '../lib/news-view';
import { addDays, dateIn } from '../lib/zone-time';
import { createRejections, type Mailer } from './mail/mailer';
import { mailBrand, renderNotice, type MailBrand, type NoticeMail } from './mail/templates';
import { moduleOn } from './modules';
import { parseNotice } from './news-notice';
import { ACTIVE_USER, REACHABLE, verifiedEmail } from './notify-audience';
import { pgCode } from './pg-error';
import { PUSH_TEXTS } from './push-texts';
import { lastRound, RETRY_MINUTES, ROUND } from './question-notify';
import { inVisibleSection, visibleItem } from './visibility';
import {
  allowedPushEndpoint,
  pushRequest,
  type PushMessage,
  type PushTarget,
  type VapidKeys,
} from './web-push';

const {
  notificationJobs: jobs,
  notificationSettings,
  pushSubscriptions,
  newsPosts,
  lessonEvents,
  contentItems,
  collections,
  collectionItems,
  collectionFollows,
  quizzes,
  users,
  siteSettings,
} = schema;

/**
 * Уведомления слушателям (ADR 0020): о записях «Новостей» — сразу, как
 * преподаватель нажал «Сообщить», и ежедневная сводка в ROUND.hour по времени
 * сайта (новые уроки в плейлистах, за которыми человек следит, и тесты, которые
 * пора повторить). Каналы — push в браузере и письма; что и куда, человек
 * включает сам, и всё это проверяется ещё раз перед отправкой.
 *
 * В журнал идут только счётчики: ни id, ни адресов, ни текстов.
 */

const DAY = 86_400_000;

export const DIGEST = {
  hour: ROUND.hour,
  /** Урок или срок повторения старше этого в сводку уже не попадает. */
  staleDays: 3,
  /** Сколько новых уроков перечислить в письме; об остальных — «и ещё N». */
  maxLessons: 10,
} as const;

/** Уведомление о записи позже этого — уже не новость. */
const NEWS_MAX_AGE_MS = 2 * DAY;
/** Сводка, которую не удалось отправить за это время, не отправляется. */
const DIGEST_MAX_AGE_MS = DIGEST.staleDays * DAY;
/** На это время задание «занято» обработчиком; если он упал, задание вернётся само. */
const LEASE_MS = 10 * 60_000;
/** Заданий за проход и сколько из них отправляются одновременно. */
const BATCH = 50;
const PARALLEL = 5;
/** Ожидание ответа службы push. */
export const PUSH_TIMEOUT_MS = 15_000;
/**
 * Служба push отказывает (401, 403) столько дней подряд, и ни одной доставки —
 * подписка удаляется. Сразу нельзя: так отвечают и при ошибке на стороне сайта
 * (часы сервера, ключи VAPID), и тогда пропали бы все подписки.
 */
export const REFUSED_DAYS = 7;

/** Раздел материала или плейлиста виден слушателям (таблица под именем alias). */
const SECTION_VISIBLE = (alias: 'ci' | 'c') =>
  sql.raw(
    `(${alias}.section_id IS NULL OR EXISTS (SELECT 1 FROM sections vs WHERE vs.id = ${alias}.section_id AND vs.visible))`,
  );

export type DispatchRun = {
  /** Сводок поставлено в очередь. */
  digests: number;
  /** Заданий выполнено: ушло письмо, push или оба. */
  delivered: number;
  emails: number;
  pushes: number;
  /** Отправлять нечего или некуда (запись сняли, уведомления выключили). */
  skipped: number;
  /** Почта или служба push не ответили; будет повтор. */
  retried: number;
  /** Повторы кончились или уведомление устарело. */
  dropped: number;
  /** Писем не принято: такого адреса нет. Повтора не будет. */
  rejected: number;
  /** Браузеров отписано: служба push сказала, что подписки больше нет. */
  gone: number;
  /** Отказов служб push (401, 403): подписка остаётся, если отказы не идут неделю. */
  refused: number;
};

/** Ответ службы push: код HTTP; сбой сети и таймаут — исключение. */
export type PushSender = (request: {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}) => Promise<number>;

/** Отправка push: без переходов по редиректам и с таймаутом. */
export const fetchPush: PushSender = async ({ url, headers, body }) => {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: new Uint8Array(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
  await res.body?.cancel().catch(() => undefined);
  return res.status;
};

/** Сбой прохода. Наружу — только код ошибки базы: в исходной есть запрос с id. */
export class DispatchFailure extends Error {
  override readonly name = 'DispatchFailure';
  constructor(readonly code: string | undefined) {
    super(`notify dispatch failed${code ? ` (${code})` : ''}`);
  }
}

type Job = typeof jobs.$inferSelect;
/** icon — значок сайта для push (путь на сайте, как в манифесте). */
type Site = { zone: string; brand: (locale: Locale) => MailBrand; main: Locale; icon: string };
type Settings = { email: boolean; news: boolean; lessons: boolean; reviews: boolean };
type Person = {
  settings: Settings;
  /** На каком языке писать и от чьего имени. */
  brand: MailBrand;
  email: string | null;
  devices: Array<PushTarget & { id: string }>;
};
type Content = {
  mail: NoticeMail;
  push: PushMessage;
  ttlSeconds: number;
  urgency: 'normal' | 'high';
};

/** Однострочный отрывок для push: без переносов, не длиннее max знаков. */
export function excerpt(text: string, max = 140): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length <= max
    ? line
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

export function createNotifyDispatcher(deps: {
  db: Database;
  mailer: Mailer;
  appUrl: string;
  /** Ключи VAPID; null — push выключен (ключей нет), уходят только письма. */
  push: VapidKeys | null;
  sendPush?: PushSender;
  now?: () => Date;
}) {
  const { db, mailer, appUrl } = deps;
  const now = deps.now ?? (() => new Date());
  const sendPush = deps.sendPush ?? fetchPush;
  const rejections = createRejections();
  const settingsUrl = `${appUrl}/me/notifications`;
  const free = (at: Date) => or(isNull(jobs.leaseUntil), lt(jobs.leaseUntil, at));

  async function site(): Promise<Site> {
    const s = parseSiteSettings(await db.select().from(siteSettings));
    const main = s['site.locales'].default;
    return {
      zone: s['site.time_zone'],
      main,
      icon: `${s['site.assets']}/icon-192.png`,
      brand: (locale) => mailBrand(s, locale),
    };
  }

  // ── сводка ──────────────────────────────────────────────────────────────────

  /** Час сводки, для которого этот обработчик её уже решил. */
  let decided: number | null = null;

  /**
   * Сводка — раз в вечер: новые уроки, вышедшие до часа сводки, и сроки
   * повторения, наступившие к этому дню. Решает один обработчик за раз
   * (рекомендательная блокировка); решённое отмечается в той же транзакции
   * (processed_at, review_reminders), поэтому повтор после перезапуска
   * ничего не удваивает, а пропущенный вечер (обработчик стоял) досылается.
   * Скрытое от слушателей (раздел скрыт) в сводку не попадает.
   */
  async function digest(s: Site, run: DispatchRun): Promise<void> {
    const at = now();
    const cutoff = lastRound(s.zone, at, DIGEST.hour);
    if (decided === cutoff.getTime()) return;
    const roundOn = dateIn(s.zone, cutoff);
    const stale = new Date(cutoff.getTime() - DIGEST.staleDays * DAY);
    const reviewsOn = await moduleOn(db, 'quizzes');
    const queued = await db.transaction(
      async (tx): Promise<number | 'busy'> => {
        const { rows: lock } = await tx.execute<{ ok: boolean }>(
          sql`SELECT pg_try_advisory_xact_lock(hashtext('notify-dispatch:digest')) AS ok`,
        );
        if (!lock[0]?.ok) return 'busy';
        // давние события — без уведомления: «новый урок» недельной давности не новость
        await tx
          .update(lessonEvents)
          .set({ processedAt: sql`now()` })
          .where(and(isNull(lessonEvents.processedAt), lt(lessonEvents.publishedAt, stale)));
        // Задания пишет сама база: подписчиков и уроков могут быть тысячи, и все пары
        // в память обработчика не поместились бы. До отметки processed_at ниже.
        const { rows: told } = await tx.execute<{ user_id: string }>(sql`
        INSERT INTO notification_jobs (id, user_id, kind, round_on, lesson_ids, quiz_ids)
        SELECT gen_random_uuid(), n.user_id, 'digest', ${roundOn}::date,
               array_agg(n.lesson_id ORDER BY n.published_at, n.lesson_id), '{}'
          FROM (
        SELECT f.user_id, e.content_item_id AS lesson_id, min(e.published_at) AS published_at
          FROM lesson_events e
          JOIN content_items ci ON ci.id = e.content_item_id
                               AND ci.status = 'published' AND ci.deleted_at IS NULL
                               AND ${SECTION_VISIBLE('ci')}
          JOIN collection_items i ON i.content_item_id = e.content_item_id
          JOIN collections c ON c.id = i.collection_id
                            AND c.status = 'published' AND c.deleted_at IS NULL
                            AND ${SECTION_VISIBLE('c')}
          JOIN collection_follows f ON f.collection_id = c.id
          JOIN users u ON u.id = f.user_id
          LEFT JOIN notification_settings s ON s.user_id = u.id
         WHERE e.processed_at IS NULL AND e.published_at < ${cutoff.toISOString()}::timestamptz
           AND ${ACTIVE_USER} AND coalesce(s.lessons, true) AND ${REACHABLE}
         GROUP BY f.user_id, e.content_item_id
               ) n
         GROUP BY n.user_id
        ON CONFLICT (user_id, round_on) DO UPDATE SET
          lesson_ids = ARRAY(SELECT DISTINCT unnest(notification_jobs.lesson_ids || EXCLUDED.lesson_ids))
        RETURNING user_id`);
        // урок, который сейчас не на сайте (снят, в корзине, в скрытом разделе) или ещё
        // ни в одном видимом плейлисте, ждёт: появится в эти дни — попадёт в сводку
        await tx.execute(sql`
        UPDATE lesson_events e SET processed_at = now()
          FROM content_items ci
         WHERE ci.id = e.content_item_id AND ci.status = 'published' AND ci.deleted_at IS NULL
           AND ${SECTION_VISIBLE('ci')}
           AND EXISTS (SELECT 1 FROM collection_items i JOIN collections c ON c.id = i.collection_id
                        WHERE i.content_item_id = ci.id AND c.status = 'published'
                          AND c.deleted_at IS NULL AND ${SECTION_VISIBLE('c')})
           AND e.processed_at IS NULL AND e.published_at < ${cutoff.toISOString()}::timestamptz`);

        const people = new Set(told.map((r) => r.user_id));
        if (reviewsOn) {
          // срок повторения считается по попыткам (lib/review.ts); пары, где за
          // последние 30 + staleDays дней попыток не было, наступившего срока не имеют
          const since = new Date(cutoff.getTime() - (30 + DIGEST.staleDays) * DAY);
          const { rows: pairs } = await tx.execute<{
            user_id: string;
            quiz_id: string;
            attempts: number[];
          }>(sql`
          SELECT a.user_id, a.quiz_id, array_agg((extract(epoch FROM a.created_at) * 1000)::float8 ORDER BY a.created_at) AS attempts
            FROM quiz_attempts a
            JOIN quizzes q ON q.id = a.quiz_id AND q.status = 'published'
            JOIN users u ON u.id = a.user_id
            LEFT JOIN notification_settings s ON s.user_id = u.id
           WHERE ${ACTIVE_USER} AND coalesce(s.reviews, true) AND ${REACHABLE}
             AND EXISTS (SELECT 1 FROM quiz_attempts r
                          WHERE r.user_id = a.user_id AND r.quiz_id = a.quiz_id
                            AND r.created_at >= ${since.toISOString()}::timestamptz)
           GROUP BY a.user_id, a.quiz_id`);
          const oldest = addDays(roundOn, -(DIGEST.staleDays - 1));
          const due = pairs.flatMap((p) => {
            const plan = reviewPlan(
              p.attempts.map((ms) => new Date(Number(ms))),
              s.zone,
            );
            return plan.dueOn && plan.dueOn <= roundOn && plan.dueOn >= oldest
              ? [{ userId: p.user_id, quizId: p.quiz_id, dueOn: plan.dueOn }]
              : [];
          });
          if (due.length > 0) {
            // о каждом сроке — один раз: что уже напоминали, вставка пропустит
            const fresh = await tx
              .insert(schema.reviewReminders)
              .values(due)
              .onConflictDoNothing()
              .returning({
                userId: schema.reviewReminders.userId,
                quizId: schema.reviewReminders.quizId,
              });
            const quizzes = new Map<string, string[]>();
            for (const r of fresh) {
              quizzes.set(r.userId, [...(quizzes.get(r.userId) ?? []), r.quizId]);
            }
            for (const [userId, ids] of quizzes) {
              people.add(userId);
              // уроки того же вечера и их порядок остаются
              await tx.execute(sql`
              INSERT INTO notification_jobs (id, user_id, kind, round_on, lesson_ids, quiz_ids)
              VALUES (gen_random_uuid(), ${userId}::uuid, 'digest', ${roundOn}::date, '{}',
                      ${`{${ids.join(',')}}`}::uuid[])
              ON CONFLICT (user_id, round_on) DO UPDATE SET
                quiz_ids = ARRAY(SELECT DISTINCT unnest(notification_jobs.quiz_ids || EXCLUDED.quiz_ids))`);
            }
          }
        }
        return people.size;
        // один снимок базы на всю сводку: урок, вышедший, пока она решалась, не будет
        // отмечен разосланным, не попав в неё, — он уйдёт в следующую
      },
      { isolationLevel: 'repeatable read' },
    );
    if (queued === 'busy') return;
    decided = cutoff.getTime();
    run.digests += queued;
  }

  // ── отправка ────────────────────────────────────────────────────────────────

  /** Кто получает: настройки, подтверждённая почта (если письма включены), браузеры. */
  async function person(userId: string, s: Site): Promise<Person | null> {
    const [u] = await db
      .select({
        locale: users.locale,
        email: notificationSettings.email,
        news: notificationSettings.news,
        lessons: notificationSettings.lessons,
        reviews: notificationSettings.reviews,
      })
      .from(users)
      .leftJoin(notificationSettings, eq(notificationSettings.userId, users.id))
      .where(and(eq(users.id, userId), eq(users.status, 'active'), isNull(users.deletedAt)));
    if (!u) return null;
    const settings: Settings = {
      email: u.email ?? false,
      news: u.news ?? true,
      lessons: u.lessons ?? true,
      reviews: u.reviews ?? true,
    };
    const email = settings.email ? await verifiedEmail(db, userId) : null;
    const devices = deps.push
      ? await db
          .select({
            id: pushSubscriptions.id,
            endpoint: pushSubscriptions.endpoint,
            p256dh: pushSubscriptions.p256dh,
            auth: pushSubscriptions.auth,
          })
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.userId, userId))
      : [];
    return { settings, brand: s.brand(u.locale), email, devices };
  }

  /**
   * Уведомление о записи «Новостей» — по тексту, который база запомнила, когда
   * преподаватель нажал «Сообщить» (news_posts.notice): правка после этого
   * рассылку не меняет. Запись должна быть всё ещё на сайте.
   */
  async function newsContent(job: Job, who: Person, s: Site): Promise<Content | null> {
    if (!who.settings.news || !job.newsId) return null;
    const [post] = await db
      .select({ id: newsPosts.id, kind: newsPosts.kind, notice: newsPosts.notice })
      .from(newsPosts)
      .where(and(eq(newsPosts.id, job.newsId), eq(newsPosts.status, 'published')));
    const notice = post ? parseNotice(post.notice) : null;
    if (!post || !notice) return null;
    const [newsOn, liveOn] = await Promise.all([moduleOn(db, 'news'), moduleOn(db, 'live')]);
    if (!newsOn || (post.kind === 'live' && !liveOn)) return null;
    const page = `${appUrl}/news/${post.id}`;
    const { locale } = who.brand;
    const words = PUSH_TEXTS[locale];
    // повтор о той же записи: та же метка заменяет прежнее уведомление, но со звуком
    const push = {
      title: notice.update ? words.updated(notice.title) : notice.title,
      url: `/news/${post.id}`,
      tag: `news-${post.id}`,
      ...(notice.update ? { renotify: true } : {}),
    };
    const base = { title: notice.title, body: notice.body, link: notice.link, page };
    if (post.kind === 'announcement' || !notice.startsAt || !notice.platform) {
      return {
        mail: { kind: 'announcement', ...base, update: notice.update },
        push: { ...push, body: excerpt(notice.body) },
        ttlSeconds: DAY / 1000,
        urgency: 'normal',
      };
    }
    const startsAt = notice.startsAt;
    const state = liveState(startsAt, now());
    if (state === 'past') return null;
    const start = liveWhen(startsAt, s.zone, locale, now());
    const when = `${start.when} (${start.zone})`;
    const platform = words.platform[notice.platform];
    // эфир начнётся раньше, чем пролежит уведомление: позже начала оно не нужно
    const untilEnd = Math.max(60, Math.floor((startsAt.getTime() - now().getTime()) / 1000));
    return {
      mail: { kind: 'live', ...base, when, platform, now: state === 'now', update: notice.update },
      push: {
        ...push,
        body: state === 'now' ? `${words.liveNow} · ${platform}` : `${when} · ${platform}`,
      },
      ttlSeconds: state === 'now' ? 3600 : Math.min(DAY / 1000, untilEnd + 3600),
      urgency: state === 'now' ? 'high' : 'normal',
    };
  }

  /** Сводка: только то, что всё ещё на сайте и что человек не выключил. */
  async function digestContent(job: Job, who: Person, s: Site): Promise<Content | null> {
    const lessons =
      who.settings.lessons && job.lessonIds.length > 0
        ? await db
            .selectDistinctOn([contentItems.id], {
              id: contentItems.id,
              slug: contentItems.slug,
              title: contentItems.title,
              publishedAt: contentItems.publishedAt,
              collectionSlug: collections.slug,
              collectionTitle: collections.title,
            })
            .from(contentItems)
            .innerJoin(collectionItems, eq(collectionItems.contentItemId, contentItems.id))
            .innerJoin(collections, eq(collections.id, collectionItems.collectionId))
            .innerJoin(
              collectionFollows,
              and(
                eq(collectionFollows.collectionId, collections.id),
                eq(collectionFollows.userId, job.userId),
              ),
            )
            .where(
              and(
                inArray(contentItems.id, job.lessonIds),
                visibleItem,
                eq(collections.status, 'published'),
                isNull(collections.deletedAt),
                inVisibleSection(collections.sectionId),
              ),
            )
            .orderBy(contentItems.id, asc(collections.slug))
        : [];
    lessons.sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0));
    const reviewsOn = who.settings.reviews && (await moduleOn(db, 'quizzes'));
    const tests =
      reviewsOn && job.quizIds.length > 0
        ? await db
            .select({ id: quizzes.id, title: quizzes.title })
            .from(quizzes)
            .where(and(inArray(quizzes.id, job.quizIds), eq(quizzes.status, 'published')))
            .orderBy(asc(quizzes.title))
        : [];
    if (lessons.length === 0 && tests.length === 0) return null;
    const words = PUSH_TEXTS[who.brand.locale];
    const text = (value: LocalizedText) => pickText(value, who.brand.locale, s.main);
    const shown = lessons.slice(0, DIGEST.maxLessons);
    const mail: NoticeMail = {
      kind: 'digest',
      lessons: shown.map((l) => ({
        title: text(l.title),
        collection: text(l.collectionTitle),
        url: `${appUrl}/l/${l.slug}?list=${l.collectionSlug}`,
      })),
      more: lessons.length - shown.length,
      quizzes: tests.map((q) => ({ title: q.title, url: `${appUrl}/tests/${q.id}` })),
      site: `${appUrl}/`,
    };
    const sameList = new Set(lessons.map((l) => l.collectionSlug)).size === 1;
    const first = lessons[0];
    const push: PushMessage =
      lessons.length > 0 && tests.length > 0
        ? {
            title: who.brand.name,
            body: words.lessonsAndTests(lessons.length, tests.length),
            url: '/',
            tag: `digest-${job.roundOn}`,
          }
        : lessons.length === 1 && first
          ? {
              title: words.newLesson,
              body: excerpt(words.lesson(text(first.title), text(first.collectionTitle))),
              url: `/l/${first.slug}?list=${first.collectionSlug}`,
              tag: `digest-${job.roundOn}`,
            }
          : lessons.length > 1 && first
            ? {
                title: words.newLessons(lessons.length),
                body: excerpt(
                  sameList
                    ? text(first.collectionTitle)
                    : lessons.map((l) => text(l.title)).join(' · '),
                ),
                url: sameList ? `/p/${first.collectionSlug}` : '/',
                tag: `digest-${job.roundOn}`,
              }
            : {
                title: tests.length === 1 ? words.reviewOne : words.reviewMany,
                body: excerpt(tests.map((q) => q.title).join(' · ')),
                url: tests.length === 1 ? `/tests/${tests[0]!.id}` : '/me/tests',
                tag: `digest-${job.roundOn}`,
              };
    return { mail, push, ttlSeconds: 12 * 3600, urgency: 'normal' };
  }

  /**
   * Push в браузеры человека, куда он ещё не дошёл. Подписки, которой больше нет
   * (404, 410), — удаляются; отказ в доступе (401, 403) — подписка остаётся, пока
   * отказы не идут REFUSED_DAYS дней подряд; 429 и 5xx, сбой сети — повтор позже.
   * Повтор шлёт только туда, где не вышло: дошедшие (delivered) запоминаются.
   */
  async function pushAll(
    devices: Person['devices'],
    content: Content,
    run: DispatchRun,
  ): Promise<{ delivered: string[]; again: boolean }> {
    const keys = deps.push;
    if (!keys) return { delivered: [], again: false };
    let again = false;
    const dead: string[] = [];
    const refused: string[] = [];
    const ok: string[] = [];
    for (const device of devices) {
      if (!allowedPushEndpoint(device.endpoint)) {
        dead.push(device.id);
        continue;
      }
      let request;
      try {
        request = pushRequest(device, content.push, keys, {
          subject: appUrl,
          now: now(),
          ttlSeconds: content.ttlSeconds,
          urgency: content.urgency,
        });
      } catch {
        // ключи браузера повреждены: уведомление этой подписке не прочитать никогда
        dead.push(device.id);
        continue;
      }
      let status: number;
      try {
        status = await sendPush(request);
      } catch {
        again = true;
        continue;
      }
      if (status >= 200 && status < 300) ok.push(device.id);
      else if (status === 404 || status === 410) dead.push(device.id);
      else if (status === 401 || status === 403) refused.push(device.id);
      else if (status === 429 || status >= 500) again = true;
      // прочие ответы (400, 413, редирект) — ошибка в самом запросе: повтор не поможет
    }
    const at = now();
    if (dead.length > 0) {
      await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, dead));
      run.gone += dead.length;
    }
    if (refused.length > 0) {
      run.refused += refused.length;
      await db
        .update(pushSubscriptions)
        .set({
          failingSince: sql`coalesce(${pushSubscriptions.failingSince}, ${at.toISOString()}::timestamptz)`,
        })
        .where(inArray(pushSubscriptions.id, refused));
      const old = await db
        .delete(pushSubscriptions)
        .where(
          and(
            inArray(pushSubscriptions.id, refused),
            lt(pushSubscriptions.failingSince, new Date(at.getTime() - REFUSED_DAYS * DAY)),
          ),
        )
        .returning({ id: pushSubscriptions.id });
      run.gone += old.length;
    }
    if (ok.length > 0) {
      await db
        .update(pushSubscriptions)
        .set({ lastSuccessAt: at, failingSince: null })
        .where(inArray(pushSubscriptions.id, ok));
    }
    run.pushes += ok.length;
    return { delivered: ok, again };
  }

  /** Задание сделано или бессмысленно — убрать (только своё: срок захвата наш). */
  async function finish(job: Job, lease: Date): Promise<void> {
    await db.delete(jobs).where(and(eq(jobs.id, job.id), eq(jobs.leaseUntil, lease)));
  }

  async function handle(job: Job, lease: Date, s: Site, run: DispatchRun): Promise<void> {
    const age = now().getTime() - job.createdAt.getTime();
    if (age > (job.kind === 'news' ? NEWS_MAX_AGE_MS : DIGEST_MAX_AGE_MS)) {
      await finish(job, lease);
      run.dropped += 1;
      return;
    }
    const who = await person(job.userId, s);
    const content = !who
      ? null
      : job.kind === 'news'
        ? await newsContent(job, who, s)
        : await digestContent(job, who, s);
    // браузеры, куда push этого задания уже дошёл в прошлую попытку, — не трогаем
    const pushed = new Set(job.pushedTo);
    const devices = who ? who.devices.filter((d) => !pushed.has(d.id)) : [];
    const wantMail = Boolean(content && who?.email && !job.emailDone);
    const wantPush = Boolean(content && deps.push && devices.length > 0 && !job.pushDone);
    if (!content || !who || (!wantMail && !wantPush)) {
      await finish(job, lease);
      // дошло в прошлую попытку, а теперь больше некуда — задание всё равно сделано
      if (job.emailDone || job.pushedTo.length > 0) run.delivered += 1;
      else run.skipped += 1;
      return;
    }
    let mailDone = job.emailDone || !wantMail;
    let again = false;
    // что-то уже дошло: письмо или push (сейчас или в прошлую попытку)
    let reached = job.emailDone || job.pushedTo.length > 0;
    if (wantMail) {
      let sent = false;
      try {
        await mailer.send({
          to: who.email!,
          ...renderNotice(content.mail, who.brand, settingsUrl),
        });
        sent = true;
        rejections.accepted();
      } catch (error) {
        // ящика нет — письмо больше не шлём, и сбоем почты это не считается
        if (rejections.final(error)) {
          mailDone = true;
          run.rejected += 1;
        } else again = true;
      }
      if (sent) {
        mailDone = true;
        reached = true;
        run.emails += 1;
        // отмечено сразу: сбой дальше (push, база, остановка) письмо второй раз не пошлёт
        await db
          .update(jobs)
          .set({ emailDone: true })
          .where(and(eq(jobs.id, job.id), eq(jobs.leaseUntil, lease)));
      }
    }
    let pushDone = job.pushDone || !wantPush;
    let pushedTo = job.pushedTo;
    if (wantPush) {
      const r = await pushAll(
        devices,
        { ...content, push: { ...content.push, icon: s.icon } },
        run,
      );
      if (r.delivered.length > 0) {
        reached = true;
        pushedTo = [...pushedTo, ...r.delivered];
      }
      if (r.again) again = true;
      else pushDone = true;
    }
    if (!again) {
      await finish(job, lease);
      if (reached) run.delivered += 1;
      else run.skipped += 1;
      return;
    }
    const wait = RETRY_MINUTES[job.attempts];
    if (wait === undefined) {
      await finish(job, lease);
      run.dropped += 1;
      return;
    }
    // доставленный канал и браузер второй раз не повторяются
    await db
      .update(jobs)
      .set({
        emailDone: mailDone,
        pushDone,
        pushedTo,
        attempts: job.attempts + 1,
        nextAttemptAt: new Date(now().getTime() + wait * 60_000),
        leaseUntil: null,
      })
      .where(and(eq(jobs.id, job.id), eq(jobs.leaseUntil, lease)));
    run.retried += 1;
  }

  /** Задания, чей срок подошёл: по BATCH за проход, по PARALLEL одновременно. */
  async function deliver(s: Site, run: DispatchRun, stop: () => boolean): Promise<void> {
    const at = now();
    const lease = new Date(at.getTime() + LEASE_MS);
    const due = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(lte(jobs.nextAttemptAt, at), free(at)))
      .orderBy(asc(jobs.nextAttemptAt), asc(jobs.id))
      .limit(BATCH)
      .for('update', { skipLocked: true });
    const taken = await db
      .update(jobs)
      .set({ leaseUntil: lease })
      .where(inArray(jobs.id, due))
      .returning();
    if (taken.length === 0) return;
    let failed = false;
    let first: unknown;
    let next = 0;
    const worker = async () => {
      while (next < taken.length) {
        const job = taken[next++]!;
        if (stop()) {
          // не начатые — сразу свободны для следующего запуска
          await db
            .update(jobs)
            .set({ leaseUntil: null })
            .where(and(eq(jobs.id, job.id), eq(jobs.leaseUntil, lease)))
            .catch(() => undefined);
          continue;
        }
        try {
          // срок захвата — с начала этого задания: задание в конце пачки начинается
          // позже. Не продлилось — его взял другой обработчик (наш срок вышел) или
          // о записи сообщили заново (задание сброшено): тогда оно не наше
          const mine = new Date(now().getTime() + LEASE_MS);
          const [fresh] = await db
            .update(jobs)
            .set({ leaseUntil: mine })
            .where(and(eq(jobs.id, job.id), eq(jobs.leaseUntil, lease)))
            .returning();
          if (fresh) await handle(fresh, mine, s, run);
        } catch (error) {
          // задание остаётся занятым до срока захвата, потом его возьмут снова
          if (!failed) [failed, first] = [true, error];
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, taken.length) }, worker));
    if (failed) throw first;
  }

  return {
    /**
     * Один проход: сводка, если пора, затем задания, чей срок подошёл (до
     * BATCH). stop() — пора остановиться: проход заканчивается после текущих
     * отправок.
     */
    async runOnce(opts: { stop?: () => boolean } = {}): Promise<DispatchRun> {
      const stop = opts.stop ?? (() => false);
      const run: DispatchRun = {
        digests: 0,
        delivered: 0,
        emails: 0,
        pushes: 0,
        skipped: 0,
        retried: 0,
        dropped: 0,
        rejected: 0,
        gone: 0,
        refused: 0,
      };
      try {
        const s = await site();
        let failed = false;
        let first: unknown;
        for (const step of [() => digest(s, run), () => deliver(s, run, stop)]) {
          if (stop()) break;
          try {
            await step();
          } catch (error) {
            if (!failed) [failed, first] = [true, error];
          }
        }
        if (failed) throw first;
      } catch (error) {
        throw new DispatchFailure(pgCode(error));
      }
      return run;
    },

    /**
     * Сколько писем ждут повтора после сбоя почты. Повтор только push сюда не
     * входит: один капризный браузер — не «почта не работает».
     */
    async retrying(): Promise<number> {
      try {
        return await db.$count(jobs, and(sql`${jobs.attempts} > 0`, eq(jobs.emailDone, false)));
      } catch (error) {
        throw new DispatchFailure(pgCode(error));
      }
    },
  };
}

export type NotifyDispatcher = ReturnType<typeof createNotifyDispatcher>;
