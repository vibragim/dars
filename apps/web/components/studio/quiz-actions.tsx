'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import Link from '@/components/link';
import { postJson } from '@/components/auth/api';
import { ActionNote, useActionNote } from '@/components/cabinet/action-note';
import { ConfirmButton } from '@/components/cabinet/confirm-button';
import { SECONDARY } from '@/components/cabinet/styles';

/**
 * Что можно сделать с тестом. Черновик правят и удаляют все, кто готовит
 * тесты; публикует, исправляет тексты опубликованного, снимает и удаляет его
 * преподаватель. Снять можно, пока тест никто не проходил. Публикуется та
 * версия, которую видно на странице (version).
 */
export function QuizActions({
  id,
  status,
  version,
  attempts,
  canPublish,
  moduleOn,
}: {
  id: string;
  status: 'draft' | 'published';
  version: string;
  attempts: number;
  canPublish: boolean;
  /** Тесты включены на сайте: иначе после публикации их не увидят. */
  moduleOn: boolean;
}) {
  const t = useTranslations('cabinet.quizzes');
  const router = useRouter();
  const { note, done } = useActionNote();
  const url = `/api/studio/quizzes/${id}`;
  const errorText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null);
  const remove = (
    <ConfirmButton
      danger
      label={t('delete')}
      question={attempts > 0 ? t('deleteQuestion', { count: attempts }) : t('deleteDraftQuestion')}
      yes={t('deleteYes')}
      run={() => postJson(url, {}, 'DELETE')}
      onDone={() => {
        router.push('/studio/tests');
        router.refresh();
      }}
      errorText={errorText}
    />
  );

  let body;
  if (status === 'draft') {
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-3">
          {canPublish ? (
            <ConfirmButton
              primary
              label={t('publish')}
              question={t('publishQuestion')}
              yes={t('publish')}
              run={async () => {
                const r = await postJson(url, { action: 'publish', seen: version });
                // пока смотрели, тест поправили: показываем свежий, публикуют его
                if (!r.ok && r.error === 'changed') router.refresh();
                return r;
              }}
              onDone={() => done(t(moduleOn ? 'savedPublished' : 'savedPublishedHidden'))}
              errorText={errorText}
            />
          ) : null}
          <Link href={`/studio/tests/${id}/edit`} className={`${SECONDARY} self-start`}>
            {t('edit')}
          </Link>
        </div>
        {canPublish ? null : <p className="text-ink-2">{t('helperHint')}</p>}
        {remove}
      </div>
    );
  } else if (!canPublish) {
    body = <p className="text-ink-2">{t('publishedHelperHint')}</p>;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Link href={`/studio/tests/${id}/edit`} className={`${SECONDARY} self-start`}>
            {t('fix')}
          </Link>
          <p className="text-sm text-ink-2">{t('fixHint')}</p>
        </div>
        {attempts === 0 ? (
          <ConfirmButton
            label={t('unpublish')}
            question={t('unpublishQuestion')}
            yes={t('unpublishYes')}
            run={() => postJson(url, { action: 'unpublish' })}
            onDone={() => done(t('savedUnpublished'))}
            errorText={errorText}
          />
        ) : (
          <p className="text-sm text-ink-2">{t('unpublishHasAttempts')}</p>
        )}
        {remove}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ActionNote note={note} />
      {body}
    </div>
  );
}
