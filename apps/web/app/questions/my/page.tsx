import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Back } from '@/components/cabinet/parts';
import { SECONDARY } from '@/components/cabinet/styles';
import { Paragraphs } from '@/components/questions/paragraphs';
import { RemovedNotice } from '@/components/questions/removed-notice';
import { WithdrawButton } from '@/components/questions/withdraw-button';
import { formatLocale } from '@/i18n/messages';
import { longDate } from '@/lib/format';
import { currentUser } from '@/server/auth/cookies';
import { loginHere } from '@/server/page-path';
import { accepting, questionActor, type MyQuestion } from '@/server/questions';
import { questions } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('questions'))('my.title'), robots: { index: false } };
}

const TONE: Record<MyQuestion['status'], string> = {
  waiting: 'border-accent text-accent',
  answered: 'border-success text-success',
  declined: 'border-line text-ink-2',
};

/** «Мои вопросы»: только свои, найденные по метке вошедшего (ADR 0018). */
export default async function MyQuestionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { removed } = await searchParams;
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  const service = questions();
  const [state, t, ctx, site] = await Promise.all([
    service.intake(),
    getTranslations('questions'),
    getTextContext(),
    getSite(),
  ]);
  if (!state.module) notFound();
  const items = await service.mine(questionActor(user));
  const date = (at: Date) => longDate(at, site['site.time_zone'], formatLocale(ctx.locale));

  return (
    <div className="flex flex-col gap-5">
      <Back href="/questions">{t('answer.back')}</Back>
      <div className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl font-bold">{t('my.title')}</h1>
        <p className="text-ink-2">{t('my.intro')}</p>
      </div>
      {/* ключ из адреса: после каждого удаления строка новая и снова берёт фокус */}
      {typeof removed === 'string' ? <RemovedNotice key={removed} text={t('my.removed')} /> : null}

      {items.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('my.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((q) => (
            <li
              key={q.id}
              className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className={`rounded-full border px-3 py-1 ${TONE[q.status]}`}>
                  {t(`my.status.${q.status}`)}
                </span>
                <span className="text-ink-2">{t('my.asked', { date: date(q.askedAt) })}</span>
              </div>
              <Paragraphs text={q.body} />
              {q.answer ? (
                <section className="flex flex-col gap-2 border-s-4 border-accent ps-4">
                  <h2 className="font-semibold">{t('my.answer')}</h2>
                  <Paragraphs text={q.answer.body} />
                  <p className="text-sm text-ink-2">
                    {q.answer.public ? t('my.published') : t('my.personal')}
                  </p>
                  {q.answer.public && q.answer.number ? (
                    <Link
                      href={`/q/${q.answer.number}`}
                      className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
                    >
                      {t('my.openPublic', { number: String(q.answer.number) })}
                    </Link>
                  ) : null}
                </section>
              ) : null}
              {q.status === 'declined' ? (
                <p className="text-sm text-ink-2">{t('my.declinedHint')}</p>
              ) : null}
              {q.status !== 'answered' ? <WithdrawButton id={q.id} /> : null}
            </li>
          ))}
        </ul>
      )}

      {accepting(state) ? (
        <Link href="/questions" className={`${SECONDARY} self-start`}>
          {t('my.ask')}
        </Link>
      ) : null}
    </div>
  );
}
