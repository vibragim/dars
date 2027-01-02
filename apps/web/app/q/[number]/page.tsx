import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { cutText } from '@it/shared';
import { Back } from '@/components/cabinet/parts';
import { SECONDARY } from '@/components/cabinet/styles';
import { AnswerCards } from '@/components/questions/answer-cards';
import { Paragraphs } from '@/components/questions/paragraphs';
import { formatLocale } from '@/i18n/messages';
import { longDate } from '@/lib/format';
import { questions } from '@/server/services';
import { getSite, getSiteText, getTextContext } from '@/server/site-config';

type Props = { params: Promise<{ number: string }> };

// Один запрос на страницу: метаданные и сама страница берут ответ отсюда.
const getAnswer = cache(async (raw: string) => {
  if (!/^[1-9]\d{0,8}$/.test(raw)) return null;
  const service = questions();
  if (!(await service.intake()).module) return null;
  return service.publicAnswer(Number(raw));
});

async function load({ params }: Props) {
  const answer = await getAnswer((await params).number);
  if (!answer) notFound();
  return answer;
}

/** Одна строка не длиннее max знаков; обрезанную помечаем многоточием. */
function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const cut = cutText(flat, max);
  return cut.length < flat.length ? `${cut.trimEnd()}…` : cut;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const answer = await load(props);
  const ctx = await getTextContext();
  const { name: siteName } = await getSiteText(ctx.locale);
  const title = clip(answer.questionText, 70);
  const description = clip(answer.body, 160);
  const url = `/q/${answer.number}`;
  // openGraph целиком: вложенный объект страницы заменяет общий из layout
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: 'article', siteName, locale: ctx.locale, title, description, url },
  };
}

/** Опубликованный ответ: вопрос без имени автора, ответ, похожие вопросы. */
export default async function AnswerPage(props: Props) {
  const answer = await load(props);
  const [t, ctx, site, similar] = await Promise.all([
    getTranslations('questions'),
    getTextContext(),
    getSite(),
    questions().similar(answer.questionText, 5, answer.number),
  ]);
  const date = longDate(answer.publishedAt, site['site.time_zone'], formatLocale(ctx.locale));

  return (
    <article className="flex flex-col gap-6">
      <Back href="/questions">{t('answer.back')}</Back>
      <header className="flex flex-col gap-2">
        {/* вопрос бывает длинным: заголовок — номер, сам вопрос — абзацами под ним */}
        <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-ink-2">
          <h1 className="font-semibold">{t('answer.label', { number: String(answer.number) })}</h1>
          {answer.topic && answer.topicId ? (
            <>
              <span aria-hidden="true">·</span>
              <Link
                href={`/questions?topic=${answer.topicId}`}
                className="text-accent underline-offset-4 hover:underline"
              >
                <bdi>{answer.topic}</bdi>
              </Link>
            </>
          ) : null}
        </div>
        <div className="font-serif text-2xl font-bold">
          <Paragraphs text={answer.questionText} />
        </div>
      </header>

      <section
        aria-labelledby="answer"
        className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5"
      >
        <h2 id="answer" className="font-serif text-xl font-bold">
          {t('answer.title')}
        </h2>
        <Paragraphs text={answer.body} />
        <p className="text-sm text-ink-2">{t('answer.published', { date })}</p>
      </section>

      {similar.length > 0 ? (
        <section aria-labelledby="similar" className="flex flex-col gap-3">
          <h2 id="similar" className="font-serif text-xl font-bold">
            {t('answer.similar')}
          </h2>
          <AnswerCards items={similar} />
        </section>
      ) : null}

      <Link href="/questions" className={`${SECONDARY} self-start`}>
        {t('answer.ask')}
      </Link>
    </article>
  );
}
