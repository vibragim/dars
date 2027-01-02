import type { Metadata } from 'next';
import Link from '@/components/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PRIMARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { Pagination } from '@/components/library';
import { AnswerCards } from '@/components/questions/answer-cards';
import { AskForm } from '@/components/questions/ask-form';
import { formatLocale } from '@/i18n/messages';
import { longDate, parsePage } from '@/lib/format';
import { loginHref } from '@/lib/return-to';
import { currentUser } from '@/server/auth/cookies';
import { ipFrom } from '@/server/http';
import { networkOf } from '@/server/network';
import { accepting, PAGE_SIZE, questionActor, QuestionsFailure } from '@/server/questions';
import { createLimiter } from '@/server/rate-limit';
import { questions } from '@/server/services';
import { getNavLabel, getTextContext } from '@/server/site-config';

/** Как у поиска по урокам: вошедшего считаем по нему самому, гостя — по сети. */
const limiter = createLimiter(120, 60_000);

type Props = {
  searchParams: Promise<{
    q?: string | string[];
    topic?: string | string[];
    page?: string | string[];
    /** Который раз повторяют поиск после отказа; см. форму. */
    again?: string | string[];
  }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

function parse(params: Awaited<Props['searchParams']>) {
  const topic = one(params.topic);
  return {
    query: one(params.q).trim().slice(0, 100),
    topicId: UUID.test(topic) ? topic.toLowerCase() : undefined,
    page: parsePage(params.page),
  };
}

/** Адрес списка с фильтрами; пустые не пишем, чтобы у одной страницы был один адрес. */
function listHref(f: { query: string; topicId?: string | undefined; page?: number }) {
  const sp = new URLSearchParams();
  if (f.topicId) sp.set('topic', f.topicId);
  if (f.query) sp.set('q', f.query);
  if (f.page && f.page > 1) sp.set('page', String(f.page));
  // к ответам: над ними форма вопроса на целый экран
  return `/questions${sp.size > 0 ? `?${sp}` : ''}#answers`;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const [t, ctx, params] = await Promise.all([
    getTranslations('questions'),
    getTextContext(),
    searchParams,
  ]);
  const f = parse(params);
  return {
    title: (await getNavLabel('questions', ctx.locale)) ?? t('title'),
    description: t('metaDescription'),
    // поиск и фильтры — не отдельные страницы
    ...(f.query || f.topicId || f.page > 1 ? { robots: { index: false } } : {}),
  };
}

type Found = Awaited<ReturnType<ReturnType<typeof questions>['publicList']>>;

/**
 * Поиск по ответам: с тем же пределом, что у поиска по урокам, а запрос, который
 * база не успела найти, — просьба уточнить его, а не страница ошибки.
 */
async function search(
  f: ReturnType<typeof parse>,
  userId: string | undefined,
): Promise<Found & { trouble?: 'tooOften' | 'tooHard' }> {
  const none = { items: [], total: 0 };
  if (f.query && limiter.take(userId ?? networkOf(ipFrom(await headers()))) !== true) {
    return { ...none, trouble: 'tooOften' };
  }
  try {
    return await questions().publicList(f);
  } catch (error) {
    // 57014 — вышло время запроса
    if (f.query && error instanceof QuestionsFailure && error.code === '57014') {
      return { ...none, trouble: 'tooHard' };
    }
    throw error;
  }
}

const CHIP = 'flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold';

/** «Вопросы»: задать вопрос преподавателю и найти ответ среди опубликованных. */
export default async function QuestionsPage({ searchParams }: Props) {
  const service = questions();
  const [state, params, ctx, t, user] = await Promise.all([
    service.intake(),
    searchParams,
    getTextContext(),
    getTranslations('questions'),
    currentUser().catch(() => null),
  ]);
  if (!state.module) notFound();
  const f = parse(params);
  const [title, topics, list, canAsk] = await Promise.all([
    getNavLabel('questions', ctx.locale),
    service.topics(ctx.locale),
    search(f, user?.userId),
    user && accepting(state) ? service.canAsk(questionActor(user)) : false,
  ]);
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  if (f.page > pages && !list.trouble) notFound();
  // «закрыт до 10 января»: дата без времени, показываем её как есть
  const until = state.until
    ? longDate(new Date(`${state.until}T00:00:00Z`), 'UTC', formatLocale(ctx.locale))
    : null;
  const filtered = Boolean(f.query || f.topicId);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl font-bold">{title ?? t('title')}</h1>
        <p className="text-ink-2">{t('intro')}</p>
        {/* форма занимает весь экран телефона: без ссылки готовых ответов не видно */}
        {!filtered && list.total > 0 ? (
          <Link
            href="#answers"
            className="flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
          >
            {t('toAnswers', { count: list.total })}
            <Icon name="down" className="shrink-0" />
          </Link>
        ) : null}
      </div>

      <section aria-labelledby="ask" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="ask" className="font-serif text-2xl font-bold">
            {t('ask.title')}
          </h2>
          {user ? (
            <Link
              href="/questions/my"
              className="flex min-h-11 items-center gap-1 text-accent underline-offset-4 hover:underline"
            >
              {t('my.title')}
              <Icon name="chevronEnd" className="rtl:-scale-x-100" />
            </Link>
          ) : null}
        </div>
        {!accepting(state) ? (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
            {!state.configured
              ? t('ask.notConfigured')
              : until
                ? t('ask.closedUntil', { date: until })
                : t('ask.closed')}
          </p>
        ) : canAsk ? (
          <div className="rounded-3xl border border-line bg-surface p-5">
            <AskForm />
          </div>
        ) : user ? (
          // вошёл, но без подтверждённой почты: форма всё равно не примет вопрос
          <p className="rounded-2xl border border-line bg-surface p-5">
            {t('ask.errors.unverified')}
          </p>
        ) : (
          <div className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5">
            <p>{t('ask.signIn')}</p>
            <Link href={loginHref('/questions')} className={`${PRIMARY} self-start`}>
              {t('ask.signInButton')}
            </Link>
          </div>
        )}
      </section>

      <section aria-labelledby="answers" className="flex flex-col gap-4">
        <h2 id="answers" className="font-serif text-2xl font-bold">
          {t('answers.title')}
        </h2>
        {list.total > 0 || filtered ? (
          <>
            <form role="search" action="/questions#answers" className="flex flex-col gap-2">
              <label htmlFor="answers-q" className="font-semibold">
                {t('answers.searchLabel')}
              </label>
              {f.topicId ? <input type="hidden" name="topic" value={f.topicId} /> : null}
              {/* поиск не удался, его повторят теми же словами: адрес должен стать другим,
                  иначе из-за якоря браузер только прокрутит страницу */}
              {list.trouble ? (
                <input type="hidden" name="again" value={parsePage(params.again) + 1} />
              ) : null}
              <div className="flex gap-2">
                <input
                  id="answers-q"
                  name="q"
                  type="search"
                  defaultValue={f.query}
                  placeholder={t('answers.searchPlaceholder')}
                  maxLength={100}
                  enterKeyHint="search"
                  autoComplete="off"
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4 text-ink placeholder:text-ink-2"
                />
                <button
                  type="submit"
                  aria-label={t('answers.search')}
                  className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-on-accent"
                >
                  <Icon name="search" />
                </button>
              </div>
            </form>
            {topics.length > 0 ? (
              <nav aria-label={t('answers.topics')}>
                <ul className="flex flex-wrap gap-2">
                  {[{ id: undefined, title: t('answers.allTopics') }, ...topics].map((topic) => {
                    const active = topic.id === f.topicId;
                    return (
                      <li key={topic.id ?? 'all'}>
                        <Link
                          href={listHref({ query: f.query, topicId: topic.id })}
                          aria-current={active ? 'page' : undefined}
                          className={`${CHIP} ${
                            active
                              ? 'border-accent bg-accent text-on-accent'
                              : 'border-line bg-surface text-ink'
                          }`}
                        >
                          <bdi>{topic.title}</bdi>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            ) : null}
          </>
        ) : null}
        {/* диктору — только итог поиска, а не весь список заново */}
        <p
          role="status"
          className={
            !filtered
              ? 'sr-only'
              : list.total > 0
                ? 'text-ink-2'
                : 'rounded-2xl border border-line bg-surface p-5 text-ink-2'
          }
        >
          {!filtered
            ? null
            : list.trouble
              ? t(`answers.${list.trouble}`)
              : list.total > 0
                ? t('answers.found', { count: list.total })
                : t('answers.nothing')}
        </p>
        {list.items.length > 0 ? (
          <AnswerCards items={list.items} />
        ) : !filtered ? (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
            {t('answers.empty')}
          </p>
        ) : null}
        <Pagination
          page={f.page}
          pages={pages}
          href={(p) => listHref({ query: f.query, topicId: f.topicId, page: p })}
        />
      </section>
    </div>
  );
}
