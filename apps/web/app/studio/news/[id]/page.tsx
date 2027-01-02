import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import Link from '@/components/link';
import { SavedNote } from '@/components/cabinet/action-note';
import { Back, NoAccess } from '@/components/cabinet/parts';
import { Icon } from '@/components/icons';
import { PostCard } from '@/components/news/post-card';
import { NewsActions } from '@/components/studio/news-actions';
import { ActivityBadge } from '@/components/studio/status-badge';
import { postDay } from '@/lib/news-view';
import { newsActor } from '@/server/news-posts';
import { newsPosts } from '@/server/services';
import { getSite } from '@/server/site-config';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.news'))('postTitle'), robots: { index: false } };
}

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string | string[]; n?: string | string[] }>;
};

/** Запись в кабинете: как её видят слушатели, сообщили ли подписчикам, действия. */
export default async function StudioNewsPostPage({ params, searchParams }: Props) {
  const user = await teamUser(['announcement.publish']);
  const t = await getTranslations('cabinet.news');
  if (!user) return <NoAccess title={t('postTitle')} />;
  const actor = newsActor(user);
  const [{ id }, { saved, n }] = await Promise.all([params, searchParams]);
  const post = await newsPosts().teamGet(actor, id);
  if (!post) notFound();
  const [site, on, audience] = await Promise.all([
    getSite(),
    newsPosts().modules(),
    newsPosts().audience(actor),
  ]);
  const zone = site['site.time_zone'];
  const now = new Date();
  const visible = post.kind === 'live' ? on.live : on.news;
  const count = Math.max(0, Number.parseInt(typeof n === 'string' ? n : '', 10) || 0);
  const savedNote =
    saved === 'notified'
      ? t('savedNotified', { count })
      : saved === 'published'
        ? t('savedPublished')
        : saved === 'changed'
          ? t(post.status === 'published' ? 'savedChanged' : 'savedDraft')
          : saved === 'draft'
            ? t('savedDraft')
            : null;

  return (
    <div className="flex flex-col gap-5">
      <Back href="/studio/news">{t('listTitle')}</Back>
      {savedNote ? <SavedNote text={savedNote} /> : null}
      {visible ? null : (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">
          {t(on.news ? 'liveOff' : 'moduleOff')}
        </p>
      )}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm text-ink-2">
            <Icon name={post.kind === 'live' ? 'live' : 'news'} width={18} height={18} />
            {t(`kind.${post.kind}`)}
          </span>
          <ActivityBadge status={post.status} />
        </div>
        <h1 dir="auto" className="align-page font-serif text-2xl font-bold wrap-anywhere">
          {post.title}
        </h1>
      </div>

      <dl className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4">
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">
            {post.status === 'draft' ? t('createdLabel') : t('publishedLabel')}
          </dt>
          <dd>{postDay(post.publishedAt ?? post.createdAt, zone, 'ru', now)}</dd>
        </div>
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-ink-2">{t('noticeLabel')}</dt>
          <dd>
            {post.notifiedAt
              ? t(
                  post.noticeState === 'changed'
                    ? 'notifiedChanged'
                    : post.noticeState === 'republished'
                      ? 'notifiedRepublished'
                      : 'notifiedOn',
                  { date: postDay(post.notifiedAt, zone, 'ru', now) },
                )
              : t('notNotified')}
          </dd>
        </div>
      </dl>

      <section aria-labelledby="preview" className="flex flex-col gap-3">
        <h2 id="preview" className="font-serif text-xl font-bold">
          {t('previewSaved')}
        </h2>
        <PostCard
          post={{
            id: post.id,
            kind: post.kind,
            title: post.title,
            body: post.body,
            link: post.link,
            platform: post.platform,
            startsAt: post.startsAt,
            publishedAt: post.publishedAt ?? post.createdAt,
            live: post.live,
          }}
          zone={zone}
          locale="ru"
          level={3}
          full
          now={now}
        />
      </section>

      {post.status === 'published' && visible ? (
        <Link
          href={`/news/${post.id}`}
          className="flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
        >
          <Icon name="eye" width={18} height={18} />
          {t('openOnSite')}
        </Link>
      ) : null}

      <section aria-labelledby="actions" className="flex flex-col gap-3">
        <h2 id="actions" className="font-serif text-xl font-bold">
          {t('actions')}
        </h2>
        <NewsActions
          id={post.id}
          status={post.status}
          version={post.version}
          live={post.live}
          notifiedOn={post.notifiedAt ? postDay(post.notifiedAt, zone, 'ru', now) : null}
          noticeState={post.noticeState}
          audience={audience}
        />
      </section>
    </div>
  );
}
