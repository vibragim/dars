import { z } from 'zod';
import { LIVE_PLATFORMS, type LivePlatform } from '../lib/news-limits';

/**
 * Текст уведомления о записи «Новостей» (ADR 0020). Его запоминает база в
 * момент «Сообщить» (news_posts.notice, триггер news_posts_guard): подписчики
 * получают то, что одобрил преподаватель, даже если запись поправят, пока
 * рассылка ещё идёт. update — уведомление не первое, и текст с прошлого изменился.
 */
export type NewsNotice = {
  title: string;
  body: string;
  link: string | null;
  startsAt: Date | null;
  platform: LivePlatform | null;
  update: boolean;
};

const Stored = z.object({
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  starts_at: z.string().nullable(),
  platform: z.enum(LIVE_PLATFORMS).nullable(),
  update: z.boolean(),
});

/** Текст из базы; не тот вид — null (такое уведомление не отправляется). */
export function parseNotice(value: unknown): NewsNotice | null {
  const r = Stored.safeParse(value);
  if (!r.success) return null;
  const startsAt = r.data.starts_at === null ? null : new Date(r.data.starts_at);
  if (startsAt && Number.isNaN(startsAt.getTime())) return null;
  return {
    title: r.data.title,
    body: r.data.body,
    link: r.data.link,
    startsAt,
    platform: r.data.platform,
    update: r.data.update,
  };
}

export type NoticeState =
  /** Подписчикам ещё не сообщали. */
  | 'none'
  /** Сообщили, и с тех пор ничего не изменилось. */
  | 'current'
  /** После уведомления изменили текст, время, площадку или ссылку. */
  | 'changed'
  /** Текст тот же, но запись снимали с публикации и опубликовали снова. */
  | 'republished';

/**
 * Можно ли сообщить ещё раз и почему. Сравнивается то, что получили подписчики,
 * с тем, что на сайте сейчас; снятие и повторная публикация — отдельный случай:
 * часть подписчиков могла ничего не получить (снятие отменяет неотправленное).
 */
export function noticeState(post: {
  title: string;
  body: string;
  link: string | null;
  startsAt: Date | null;
  platform: LivePlatform | null;
  notifiedAt: Date | null;
  publishedAt: Date | null;
  notice: unknown;
}): NoticeState {
  if (!post.notifiedAt) return 'none';
  const sent = parseNotice(post.notice);
  // отметка есть, а текста нет (запись старше этого правила) — сообщить можно
  if (!sent) return 'changed';
  const changed =
    sent.title !== post.title ||
    sent.body !== post.body ||
    sent.link !== post.link ||
    sent.platform !== post.platform ||
    (sent.startsAt?.getTime() ?? null) !== (post.startsAt?.getTime() ?? null);
  if (changed) return 'changed';
  if (post.publishedAt && post.publishedAt.getTime() > post.notifiedAt.getTime()) {
    return 'republished';
  }
  return 'current';
}
