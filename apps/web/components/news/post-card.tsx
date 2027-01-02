import { useTranslations } from 'next-intl';
import Link from '@/components/link';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { Paragraphs } from '@/components/questions/paragraphs';
import type { LiveState } from '@/lib/news-limits';
import { liveWhen, postDay, shorten } from '@/lib/news-view';
import type { NewsPostView } from '@/server/news-posts';
import { LocalTime } from './local-time';

/** Сколько знаков текста видно в ленте; дальше — «Читать полностью». */
const FEED_CHARS = 400;

/**
 * Запись «Новостей»: объявление или анонс эфира. В ленте — начало текста и
 * ссылка на страницу записи; full — вся запись (её страница и предпросмотр в
 * кабинете). Время эфира — по поясу сайта, рядом — по часам посетителя.
 */
export function PostCard({
  post,
  zone,
  locale,
  level = 3,
  full = false,
  now = new Date(),
  zoneLabel,
}: {
  post: NewsPostView;
  zone: string;
  locale: string;
  /** Уровень заголовка записи; 4 — в предпросмотре кабинета под заголовком «Так увидят». */
  level?: 1 | 2 | 3 | 4;
  full?: boolean;
  now?: Date;
  /**
   * Пояс словами, посчитанный на сервере. Нужен, когда карточку рисует браузер
   * (предпросмотр в кабинете): названия поясов у браузеров бывают свои
   * (Chromium пишет «Moscow» и по-русски).
   */
  zoneLabel?: string;
}) {
  const t = useTranslations('news');
  const Heading = `h${level}` as const;
  const titleId = `post-${post.id}`;
  const live =
    post.kind === 'live' && post.startsAt
      ? {
          state: post.live ?? 'upcoming',
          at: post.startsAt,
          ...liveWhen(post.startsAt, zone, locale, now),
          ...(zoneLabel ? { zone: zoneLabel } : {}),
        }
      : null;
  const body = full ? post.body : shorten(post.body, FEED_CHARS);
  const more = !full && body !== post.body;
  return (
    <article
      aria-labelledby={titleId}
      className={`flex min-w-0 flex-col gap-3 rounded-2xl border bg-surface p-5 ${
        live?.state === 'now' ? 'border-accent' : 'border-line'
      }`}
    >
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {live ? (
          <LiveBadge state={live.state} />
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
              <Icon name="news" width={18} height={18} />
              {t('announcement')}
            </span>
            <span aria-hidden="true" className="text-ink-2">
              ·
            </span>
            <time dateTime={post.publishedAt.toISOString()} className="text-ink-2">
              {/* в кабинете дата русская и при арабском языке: без bdi число уходит в конец */}
              <bdi>{postDay(post.publishedAt, zone, locale, now)}</bdi>
            </time>
          </>
        )}
      </p>
      <Heading
        id={titleId}
        dir="auto"
        className={`align-page font-bold wrap-anywhere ${level === 1 ? 'font-serif text-2xl' : 'text-lg leading-snug'}`}
      >
        {full ? (
          post.title
        ) : (
          <Link href={`/news/${post.id}`} className="underline-offset-4 hover:underline">
            {post.title}
          </Link>
        )}
      </Heading>
      {live ? (
        <div className="flex flex-col gap-1">
          <p className="font-semibold">
            <time dateTime={live.at.toISOString()}>
              <bdi>{t('when', { when: live.when, zone: live.zone })}</bdi>
            </time>
            {post.platform ? (
              <>
                {' · '}
                {t(`platforms.${post.platform}`)}
              </>
            ) : null}
          </p>
          {live.state === 'past' ? null : <LocalTime at={live.at.toISOString()} zone={zone} />}
        </div>
      ) : null}
      {body ? (
        // адреса нажимаются, только когда текст целиком: обрезанный адрес вёл бы не туда
        <Paragraphs text={body} {...(more ? {} : { links: { newTab: t('newTab') } })} />
      ) : null}
      {more ? (
        <Link
          href={`/news/${post.id}`}
          className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('readMore')}
          <span className="sr-only">: {post.title}</span>
        </Link>
      ) : null}
      {post.link ? (
        <a
          href={post.link}
          target="_blank"
          rel="noopener noreferrer"
          className={`${live && live.state !== 'past' ? (live.state === 'now' ? PRIMARY : SECONDARY) : SECONDARY} gap-2 self-start`}
        >
          {live && live.state !== 'past' ? t('join') : t('openLink')}
          <Icon name="external" width={16} height={16} className="shrink-0" />
          <span className="sr-only"> {t('newTab')}</span>
        </a>
      ) : live && live.state !== 'past' ? (
        // эфир уже идёт — «появится ближе к началу» звучало бы странно
        <p className="text-sm text-ink-2">
          {t(live.state === 'now' ? 'linkMissing' : 'linkLater')}
        </p>
      ) : null}
    </article>
  );
}

/** Скоро, идёт, прошёл: словами и значком, не только цветом. */
function LiveBadge({ state }: { state: LiveState }) {
  const t = useTranslations('news.live');
  if (state === 'now') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-0.5 font-semibold text-on-accent">
        <Icon name="live" width={18} height={18} />
        {t('now')}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-semibold ${state === 'past' ? 'text-ink-2' : 'text-accent'}`}
    >
      <Icon name="live" width={18} height={18} />
      {t(state)}
    </span>
  );
}
