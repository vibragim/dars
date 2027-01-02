import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { Paragraphs } from '@/components/questions/paragraphs';
import { AnswerForm } from '@/components/studio/questions/answer-form';
import { LinkByNumber } from '@/components/studio/questions/link-by-number';
import { QuestionAction } from '@/components/studio/questions/question-action';
import { PRIMARY } from '@/components/cabinet/styles';
import Link from '@/components/link';
import { StateLine } from '@/components/studio/questions/state-line';
import { longDate } from '@/lib/format';
import { isAllowed } from '@/server/auth/authorize';
import { questionActor } from '@/server/questions';
import { questionStaff } from '@/server/questions-page';
import { questions } from '@/server/services';
import { getSite } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.questions'))('question.title'),
    robots: { index: false },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK = 'flex min-h-11 items-center self-start text-accent underline underline-offset-4';

/** Один вопрос: ответить, привязать к готовому ответу, отклонить или вернуть. */
export default async function StudioQuestionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await questionStaff();
  const t = await getTranslations('cabinet.questions');
  if (!user) return <NoAccess title={t('question.title')} />;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const service = questions();
  const found = await service.question(questionActor(user), id);
  if (!found.ok) {
    if (found.error === 'not_found') notFound();
    return <NoAccess title={t('question.title')} />;
  }
  const { question, answer } = found;
  const canAnswer = isAllowed(user, 'question.answer');
  const [site, topics, similar, queue] = await Promise.all([
    getSite(),
    canAnswer ? service.topics() : [],
    canAnswer && question.status === 'new' ? service.similar(question.body, 5) : [],
    // разобрали этот — сразу к следующему, который ждёт дольше всех, не возвращаясь в список
    question.status === 'new' ? null : service.inbox(questionActor(user), { status: 'new' }),
  ]);
  const next = queue?.ok ? queue.items[0] : undefined;
  const date = longDate(question.askedAt, site['site.time_zone'], 'ru');
  const back =
    question.status === 'new' ? '/studio/questions' : `/studio/questions?status=${question.status}`;
  const state =
    question.status === 'rejected'
      ? t('question.rejectedNote')
      : !answer
        ? t('question.newNote')
        : answer.number === null
          ? t('question.answeredPrivate')
          : answer.visibility === 'public'
            ? t('question.answeredPublic', { number: String(answer.number) })
            : t('question.answeredWithdrawn', { number: String(answer.number) });

  return (
    <Screen title={t('question.title')} back={{ href: back, label: t('question.back') }}>
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4">
        <Paragraphs text={question.body} />
        <p className="text-sm text-ink-2">{t('asked', { date })}</p>
      </section>

      {/* меняется после действия: фокус переходит сюда, диктор прочтёт, что стало с вопросом */}
      <StateLine
        signature={`${question.status}:${answer?.visibility ?? ''}:${answer?.number ?? ''}:${answer?.questions ?? 0}`}
      >
        <p className="font-semibold">{state}</p>
        {answer && answer.questions > 1 ? (
          <p className="text-sm text-ink-2">{t('question.linked', { count: answer.questions })}</p>
        ) : null}
      </StateLine>
      {next && queue?.ok ? (
        <div className="flex flex-col gap-1">
          <Link href={`/studio/questions/${next.id}`} className={`${PRIMARY} self-start`}>
            {t('question.next')}
          </Link>
          <p className="text-sm text-ink-2">
            {t('question.nextLeft', { count: queue.counts.new })}
          </p>
        </div>
      ) : null}
      {answer && answer.visibility === 'public' && answer.number !== null ? (
        <a href={`/q/${answer.number}`} target="_blank" rel="noopener" className={LINK}>
          {t('question.openPublic')}
          <span className="sr-only"> {t('question.newTab')}</span>
        </a>
      ) : null}

      {question.status === 'new' && !canAnswer ? (
        <p className="text-ink-2">{t('question.moderatorNote')}</p>
      ) : null}

      {question.status === 'new' && canAnswer && similar.length > 0 ? (
        <section
          aria-labelledby="similar"
          className="flex flex-col gap-3 rounded-2xl border border-line bg-surface-2 p-4"
        >
          <h2 id="similar" className="font-serif text-xl font-bold">
            {t('question.similar')}
          </h2>
          <p className="text-sm text-ink-2">{t('question.similarHint')}</p>
          <ul className="flex flex-col gap-4">
            {similar.map((s) => (
              <li key={s.number} className="flex flex-col gap-2">
                <a href={`/q/${s.number}`} target="_blank" rel="noopener" className={LINK}>
                  <span className="line-clamp-2 wrap-anywhere">
                    {t('question.answerNumber', { number: String(s.number) })}{' '}
                    <bdi>{s.questionText}</bdi>
                  </span>
                  <span className="sr-only"> {t('question.newTab')}</span>
                </a>
                <QuestionAction questionId={question.id} action="link" number={s.number} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {question.status === 'new' && canAnswer ? (
        <>
          <AnswerForm
            mode="create"
            questionId={question.id}
            questionText={question.body}
            topics={topics}
          />
          <details className="rounded-2xl border border-line bg-surface p-4">
            <summary className="min-h-11 cursor-pointer content-center font-semibold">
              {t('question.byNumber')}
            </summary>
            <div className="pt-3">
              <LinkByNumber questionId={question.id} />
            </div>
          </details>
        </>
      ) : null}

      {question.status === 'answered' && answer ? (
        canAnswer ? (
          <AnswerForm
            key={`${answer.id}:${answer.visibility}:${answer.number}`}
            mode="edit"
            questionId={question.id}
            own={answer.questions === 1}
            answer={{ ...answer, version: answer.version.toISOString() }}
            topics={topics}
          />
        ) : (
          <section className="flex flex-col gap-2 border-s-4 border-accent ps-4">
            <Paragraphs text={answer.body} />
          </section>
        )
      ) : null}

      {question.status === 'new' ? (
        <QuestionAction questionId={question.id} action="reject" />
      ) : null}
      {question.status === 'rejected' ? (
        <QuestionAction questionId={question.id} action="restore" />
      ) : null}
      {question.status === 'answered' && answer && answer.number !== null && canAnswer ? (
        <QuestionAction questionId={question.id} action="unlink" number={answer.number} />
      ) : null}
    </Screen>
  );
}
