import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { TopicsEditor } from '@/components/studio/questions/topics-editor';
import { isAllowed } from '@/server/auth/authorize';
import { questionStaff } from '@/server/questions-page';
import { questions } from '@/server/services';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.questions'))('topics.title'),
    robots: { index: false },
  };
}

/** Темы ответов (question.answer — только преподаватель). */
export default async function TopicsPage() {
  const user = await questionStaff();
  const t = await getTranslations('cabinet.questions');
  if (!user || !isAllowed(user, 'question.answer')) return <NoAccess title={t('topics.title')} />;
  const topics = await questions().topics();
  return (
    <Screen
      title={t('topics.title')}
      intro={t('topics.intro')}
      back={{ href: '/studio/questions', label: t('question.back') }}
    >
      <TopicsEditor topics={topics} />
    </Screen>
  );
}
