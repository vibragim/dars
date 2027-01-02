'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { postJson } from '@/components/auth/api';
import { ConfirmButton } from '@/components/cabinet/confirm-button';
import { focusStateAfterRefresh } from './state-line';

type Action = 'reject' | 'restore' | 'unlink' | 'link';

/** Отклонить, вернуть, отвязать от ответа или привязать к ответу № number — с переспросом. */
export function QuestionAction({
  questionId,
  action,
  number,
}: {
  questionId: string;
  action: Action;
  number?: number;
}) {
  const t = useTranslations('cabinet.questions.question');
  const router = useRouter();
  const n = { number: String(number ?? '') };
  const text = {
    reject: { label: t('reject'), question: t('rejectQuestion'), yes: t('rejectYes') },
    restore: { label: t('restore'), question: t('restoreQuestion'), yes: t('restoreYes') },
    unlink: { label: t('unlink'), question: t('unlinkQuestion', n), yes: t('unlinkYes') },
    link: { label: t('link', n), question: t('linkQuestion', n), yes: t('linkYes') },
  }[action];
  return (
    <ConfirmButton
      {...text}
      danger={action === 'reject'}
      run={() =>
        postJson(
          `/api/studio/questions/${questionId}`,
          action === 'link' ? { action, number } : { action },
        )
      }
      onDone={() => {
        // кнопки после обновления уже не будет: фокус — на новом состоянии вопроса
        focusStateAfterRefresh();
        router.refresh();
      }}
      errorText={(code) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null)}
    />
  );
}
