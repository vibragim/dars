'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { postJson } from '@/components/auth/api';
import { ActionNote, useActionNote } from '@/components/cabinet/action-note';
import { ConfirmButton } from '@/components/cabinet/confirm-button';
import { SECONDARY } from '@/components/cabinet/styles';
import Link from '@/components/link';
import type { LiveState } from '@/lib/news-limits';
import type { NoticeState } from '@/server/news-notice';

/**
 * Что можно сделать с записью «Новостей». Публикуют, правят, снимают и удаляют
 * teacher, editor и assistant; сообщить подписчикам — только teacher (audience
 * не null), один раз, и ещё раз — если после этого изменили текст или запись
 * снимали с публикации. Публикуется и рассылается та версия, которую видно на
 * странице (version).
 */
export function NewsActions({
  id,
  status,
  version,
  live,
  notifiedOn,
  noticeState,
  audience,
}: {
  id: string;
  status: 'draft' | 'published';
  version: string;
  /** Эфир: скоро, идёт, прошёл; у объявления — null. */
  live: LiveState | null;
  /** День, когда сообщили подписчикам («24 декабря»); null — ещё не сообщали. */
  notifiedOn: string | null;
  noticeState: NoticeState;
  /** Сколько человек получат уведомление; null — сообщать может только преподаватель. */
  audience: number | null;
}) {
  const t = useTranslations('cabinet.news');
  const router = useRouter();
  const { note, done } = useActionNote();
  const url = `/api/studio/news/${id}`;
  const errorText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null);
  const edit = (
    <Link href={`/studio/news/${id}/edit`} className={`${SECONDARY} self-start`}>
      {t('edit')}
    </Link>
  );
  const remove = (
    <ConfirmButton
      danger
      label={t('delete')}
      question={t('deleteQuestion')}
      yes={t('deleteYes')}
      run={() => postJson(url, {}, 'DELETE')}
      onDone={() => {
        router.push('/studio/news');
        router.refresh();
      }}
      errorText={errorText}
    />
  );

  let notice = null;
  if (status === 'published') {
    if (audience === null) {
      notice = <p className="text-ink-2">{t('notifyTeacherOnly')}</p>;
    } else if (live === 'past') {
      notice = <p className="text-ink-2">{t('notifyPast')}</p>;
    } else if (notifiedOn && noticeState === 'current') {
      notice = <p className="text-ink-2">{t('notifiedAlready', { date: notifiedOn })}</p>;
    } else if (audience === 0) {
      notice = <p className="text-ink-2">{t('notifyNobody')}</p>;
    } else {
      const again = notifiedOn !== null && noticeState !== 'none';
      notice = (
        <div className="flex flex-col gap-2">
          {again ? (
            <p className="text-ink-2">
              {t(noticeState === 'republished' ? 'republishedAfterNotice' : 'changedAfterNotice', {
                date: notifiedOn,
              })}
            </p>
          ) : null}
          <ConfirmButton
            primary
            label={
              !again
                ? t('notifyNow')
                : noticeState === 'republished'
                  ? t('notifyRepeat')
                  : t('notifyAgain')
            }
            question={t('notifyQuestion', { count: audience })}
            yes={t('notifyYes')}
            run={async () => {
              const r = await postJson(url, { action: 'notify', seen: version });
              // пока смотрели, запись поправили: показываем свежую, сообщают о ней
              if (!r.ok && r.error === 'changed') router.refresh();
              return r;
            }}
            onDone={(data) => done(t('savedNotified', { count: Number(data.recipients ?? 0) }))}
            errorText={(code) => errorText(code === 'changed' ? 'changedNotify' : code)}
          />
        </div>
      );
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ActionNote note={note} />
      {status === 'draft' ? (
        <div className="flex flex-col gap-3">
          {live === 'past' ? (
            <p className="rounded-xl border border-danger p-4 text-danger">{t('pastDraft')}</p>
          ) : (
            <ConfirmButton
              primary
              label={t('publish')}
              question={t('publishQuestion')}
              yes={t('publish')}
              run={async () => {
                const r = await postJson(url, { action: 'publish', seen: version });
                // пока смотрели, запись поправили: показываем свежую, публикуют её
                if (!r.ok && r.error === 'changed') router.refresh();
                return r;
              }}
              onDone={() => done(t('savedPublished'))}
              errorText={errorText}
            />
          )}
          {edit}
          {remove}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {notice}
          {edit}
          <ConfirmButton
            label={t('unpublish')}
            question={t('unpublishQuestion')}
            yes={t('unpublishYes')}
            run={() => postJson(url, { action: 'unpublish' })}
            onDone={() => done(t('savedUnpublished'))}
            errorText={errorText}
          />
          {remove}
        </div>
      )}
    </div>
  );
}
