import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { Back } from '@/components/back';
import { PollBlock } from '@/components/polls/poll-block';
import { shorten } from '@/lib/news-view';
import { currentUser } from '@/server/auth/cookies';
import { pollActor } from '@/server/polls';
import { polls } from '@/server/services';
import { getNavLabel, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

const getPoll = cache(async (id: string) => {
  const user = await currentUser();
  return polls().get(user ? pollActor(user) : null, id);
});

/** Название вкладки — начало вопроса. */
const clip = (text: string) => (text.length > 70 ? `${text.slice(0, 69).trimEnd()}…` : text);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const poll = await getPoll((await params).id);
  if (!poll) notFound();
  const options = poll.options.map((o) => o.text).join(' · ');
  return {
    title: clip(poll.question.replace(/\s+/g, ' ')),
    description: shorten(options, 160),
    alternates: { canonical: `/polls/${poll.id}` },
  };
}

/** Отдельная страница опроса: на неё ведут Главная и ссылки из ленты. */
export default async function PollPage({ params }: Props) {
  const { id } = await params;
  const poll = await getPoll(id);
  if (!poll) notFound();
  const [ctx, t] = await Promise.all([getTextContext(), getTranslations('news')]);
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/news">{(await getNavLabel('news', ctx.locale)) ?? t('title')}</Back>
      </div>
      <PollBlock poll={poll} here={`/polls/${poll.id}`} level={1} />
    </div>
  );
}
