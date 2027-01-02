import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { QuizWizard } from '@/components/studio/quiz-wizard';
import { pickedPlace } from '@/server/activity-pages';
import { isAllowed } from '@/server/auth/authorize';
import { quizActor } from '@/server/quizzes';
import { quizzes } from '@/server/services';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.quizzes'))('editTitle'),
    robots: { index: false },
  };
}

type Props = { params: Promise<{ id: string }> };

/**
 * Черновик правят все, кто готовит тесты. У опубликованного преподаватель
 * исправляет только тексты: устройство и верные ответы остаются прежними.
 */
export default async function EditTestPage({ params }: Props) {
  const user = await teamUser(['quiz.create']);
  const t = await getTranslations('cabinet.quizzes');
  if (!user) return <NoAccess title={t('editTitle')} />;
  const { id } = await params;
  const quiz = await quizzes().teamGet(quizActor(user), id);
  if (!quiz) notFound();
  const canPublish = isAllowed(user, 'quiz.publish');
  const locked = quiz.status === 'published';
  if (locked && !canPublish) redirect(`/studio/tests/${quiz.id}`);
  return (
    <Screen
      title={locked ? t('fixTitle') : t('editTitle')}
      back={{ href: `/studio/tests/${quiz.id}`, label: t('quizTitle') }}
    >
      <QuizWizard
        quizId={quiz.id}
        version={quiz.version}
        initial={{
          title: quiz.title,
          intro: quiz.intro ?? '',
          // id — чтобы исправления опубликованного легли ровно на свои вопросы и варианты
          questions: quiz.questions.map((q) => ({
            id: q.id,
            text: q.text,
            explanation: q.explanation ?? '',
            options: q.options.map((o) => ({ id: o.id, text: o.text, correct: o.correct })),
          })),
          place: await pickedPlace(quiz.place),
        }}
        canPublish={canPublish}
        locked={locked}
      />
    </Screen>
  );
}
