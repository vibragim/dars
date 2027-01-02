import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Back } from '@/components/back';
import Link from '@/components/link';
import { QuizCard } from '@/components/quizzes/quiz-card';
import { quizCardData } from '@/components/quizzes/quiz-data';
import { currentUser } from '@/server/auth/cookies';
import { loginHere } from '@/server/page-path';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('quizzes'))('mine.title'), robots: { index: false } };
}

/**
 * «Мои тесты»: пройденные тесты, последний и лучший результат, что пора
 * повторить и когда следующее повторение (на следующий день, через 7 и через
 * 30 дней — каждый раз от засчитанного повторения, lib/review.ts).
 */
export default async function MyTestsPage() {
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  const [t, tm, list] = await Promise.all([
    getTranslations('quizzes'),
    getTranslations('me'),
    quizzes().mine(quizActor(user)),
  ]);
  const cards = await Promise.all(list.map((q) => quizCardData(q)));
  const due = list.filter((q) => q.mine.due).length;
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/me">{tm('title')}</Back>
      </div>
      <div className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl font-bold">{t('mine.title')}</h1>
        <p className="text-ink-2">{t('mine.intro')}</p>
      </div>
      {due > 0 ? (
        <p className="font-semibold text-accent">{t('mine.due', { count: due })}</p>
      ) : null}
      {cards.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {cards.map((quiz) => (
            <li key={quiz.id}>
              <QuizCard quiz={quiz} detailed />
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
          {t.rich('mine.empty', {
            news: (chunks) => (
              <Link href="/news" className="text-accent underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </div>
  );
}
