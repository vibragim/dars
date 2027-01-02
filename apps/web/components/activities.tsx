import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { Icon } from '@/components/icons';
import { PollBlock } from '@/components/polls/poll-block';
import { QuizCard } from '@/components/quizzes/quiz-card';
import { quizCardData } from '@/components/quizzes/quiz-data';
import { attempt } from '@/server/attempt';
import { currentUser } from '@/server/auth/cookies';
import type { PlaceRef } from '@/server/places';
import { pollActor } from '@/server/polls';
import { polls, quizzes } from '@/server/services';

const load = cache(async (kind: PlaceRef['kind'], id: string) => {
  const user = await currentUser();
  const actor = user ? pollActor(user) : null;
  const [p, q] = await Promise.all([
    attempt('activities: polls', () => polls().attached(actor, { kind, id }), []),
    attempt('activities: quizzes', () => quizzes().attached(actor, { kind, id }), []),
  ]);
  return { polls: p.value, quizzes: q.value };
});

const titleKey = (a: Awaited<ReturnType<typeof load>>) =>
  a.quizzes.length === 0 ? 'polls' : a.polls.length === 0 ? 'quizzes' : 'both';

/** Ссылка сверху страницы к блоку «Опрос и тест», когда он стоит ниже длинного списка. */
export async function ActivitiesLink({ place }: { place: PlaceRef }) {
  const found = await load(place.kind, place.id);
  if (found.polls.length + found.quizzes.length === 0) return null;
  const t = await getTranslations('activities');
  return (
    <a
      href="#activities"
      className="flex min-h-11 items-center gap-2 self-start text-accent underline underline-offset-4"
    >
      <Icon name={found.polls.length > 0 ? 'poll' : 'check'} width={18} height={18} />
      {t(titleKey(found))}
    </a>
  );
}

/**
 * Опросы и тесты урока или плейлиста (решение владельца 23.12: к уроку и
 * плейлисту — и опрос мнений, и тест знаний). Сбой здесь не ломает страницу.
 */
export async function Activities({ place, here }: { place: PlaceRef; here: string }) {
  const found = await load(place.kind, place.id);
  if (found.polls.length + found.quizzes.length === 0) return null;
  const t = await getTranslations('activities');
  const cards = await Promise.all(found.quizzes.map((c) => quizCardData(c, { showPlace: false })));
  return (
    <section aria-labelledby="activities" className="flex flex-col gap-3">
      <h2 id="activities" className="font-serif text-xl font-bold">
        {t(titleKey(found))}
      </h2>
      <ul className="flex flex-col gap-3">
        {found.polls.map((poll) => (
          <li key={poll.id}>
            <PollBlock poll={poll} here={here} level={3} showPlace={false} />
          </li>
        ))}
        {cards.map((quiz) => (
          <li key={quiz.id}>
            <QuizCard quiz={quiz} level={3} />
          </li>
        ))}
      </ul>
    </section>
  );
}
