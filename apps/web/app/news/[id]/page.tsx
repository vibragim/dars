import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { Back } from '@/components/back';
import { PostCard } from '@/components/news/post-card';
import { formatLocale } from '@/i18n/messages';
import { liveWhen, shorten } from '@/lib/news-view';
import { newsPosts } from '@/server/services';
import { getNavLabel, getSite, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

const getPost = cache((id: string) => newsPosts().get(id));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await getPost((await params).id);
  if (!post) notFound();
  const [site, ctx, t] = await Promise.all([getSite(), getTextContext(), getTranslations('news')]);
  // у эфира в описании — когда он: это первое, что ищут в выдаче и в превью ссылки
  const when = post.startsAt
    ? t('when', liveWhen(post.startsAt, site['site.time_zone'], formatLocale(ctx.locale)))
    : null;
  const text = shorten(post.body.replace(/\s+/g, ' ').trim(), 160);
  const description = [when, text].filter(Boolean).join('. ');
  return {
    title: shorten(post.title, 70),
    ...(description ? { description } : {}),
    alternates: { canonical: `/news/${post.id}` },
  };
}

/** Запись «Новостей» целиком: на неё ведут лента, Главная, письма и push. */
export default async function NewsPostPage({ params }: Props) {
  const post = await getPost((await params).id);
  if (!post) notFound();
  const [site, ctx, t] = await Promise.all([getSite(), getTextContext(), getTranslations('news')]);
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/news">{(await getNavLabel('news', ctx.locale)) ?? t('title')}</Back>
      </div>
      <PostCard
        post={post}
        zone={site['site.time_zone']}
        locale={formatLocale(ctx.locale)}
        level={1}
        full
      />
    </div>
  );
}
