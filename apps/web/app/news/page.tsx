import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Pagination } from '@/components/library';
import { PostCard } from '@/components/news/post-card';
import { PollBlock } from '@/components/polls/poll-block';
import { PollRows } from '@/components/polls/poll-rows';
import { QuizCard } from '@/components/quizzes/quiz-card';
import { quizCardData } from '@/components/quizzes/quiz-data';
import { formatLocale } from '@/i18n/messages';
import { parsePage } from '@/lib/format';
import { currentUser } from '@/server/auth/cookies';
import { pollActor } from '@/server/polls';
import { news } from '@/server/services';
import { getNavLabel, getSite, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ page?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const [t, ctx, { page }] = await Promise.all([
    getTranslations('news'),
    getTextContext(),
    searchParams,
  ]);
  return {
    title: (await getNavLabel('news', ctx.locale)) ?? t('title'),
    description: t('metaDescription'),
    ...(parsePage(page) > 1 ? { robots: { index: false } } : {}),
  };
}

/**
 * «Новости» (ТЗ): сверху эфиры, которые скоро начнутся или идут, и открытые
 * опросы; ниже — объявления, прошедшие эфиры, завершённые опросы и тесты,
 * новые первыми.
 */
export default async function NewsPage({ searchParams }: Props) {
  const page = parsePage((await searchParams).page);
  const [t, ctx, user, site] = await Promise.all([
    getTranslations('news'),
    getTextContext(),
    currentUser(),
    getSite(),
  ]);
  const zone = site['site.time_zone'];
  const locale = formatLocale(ctx.locale);
  const feed = await news().feed(user ? pollActor(user) : null, { page });
  if (page > feed.pages) notFound();
  const href = (p: number) => (p > 1 ? `/news?page=${p}` : '/news');
  const here = href(page);
  const cards = new Map(
    await Promise.all(
      feed.items.flatMap((i) =>
        i.kind === 'quiz' ? [quizCardData(i.quiz).then((c) => [i.quiz.id, c] as const)] : [],
      ),
    ),
  );
  const empty = feed.lives.length === 0 && feed.pinned.length === 0 && feed.items.length === 0;
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-serif text-3xl font-bold">
        {(await getNavLabel('news', ctx.locale)) ?? t('title')}
      </h1>
      {feed.pinned.length > 0 ? (
        <section aria-labelledby="now" className="flex flex-col gap-3">
          <h2 id="now" className="sr-only">
            {t('now')}
          </h2>
          {/* закреплённый опрос — сверху, сразу под заголовком страницы (ТЗ); под скрытым
              заголовком раздела вопрос опроса — третьего уровня */}
          {feed.pinned.slice(0, 1).map((poll) => (
            <PollBlock key={poll.id} poll={poll} here={here} level={3} pinned />
          ))}
          {/* остальные открытые — строками: целиком они уводят эфиры и объявления далеко вниз */}
          <PollRows polls={feed.pinned.slice(1)} />
        </section>
      ) : null}
      {feed.lives.length > 0 ? (
        <section aria-labelledby="lives" className="flex flex-col gap-3">
          <h2 id="lives" className="font-serif text-xl font-bold">
            {t('lives')}
          </h2>
          <ul className="flex flex-col gap-3">
            {feed.lives.map((post) => (
              <li key={post.id}>
                <PostCard post={post} zone={zone} locale={locale} level={3} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {feed.items.length > 0 ? (
        <section aria-labelledby="feed" className="flex flex-col gap-3">
          <h2 id="feed" className="font-serif text-xl font-bold">
            {t('all')}
          </h2>
          <ul className="flex flex-col gap-3">
            {feed.items.map((item) => {
              const quiz = item.kind === 'quiz' ? cards.get(item.quiz.id) : undefined;
              return (
                <li
                  key={
                    item.kind === 'poll'
                      ? item.poll.id
                      : item.kind === 'quiz'
                        ? item.quiz.id
                        : item.post.id
                  }
                >
                  {item.kind === 'poll' ? (
                    <PollBlock poll={item.poll} here={here} level={3} />
                  ) : item.kind === 'post' ? (
                    <PostCard post={item.post} zone={zone} locale={locale} level={3} />
                  ) : quiz ? (
                    <QuizCard quiz={quiz} level={3} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {empty ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
      ) : null}
      <Pagination page={page} pages={feed.pages} href={href} />
    </div>
  );
}
