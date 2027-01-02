import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { CollectionGrid, ItemList, Pagination } from '@/components/library';
import { Icon } from '@/components/icons';
import Link from '@/components/link';
import { AnswerCards } from '@/components/questions/answer-cards';
import { parsePage } from '@/lib/format';
import { currentUser } from '@/server/auth/cookies';
import { ipFrom } from '@/server/http';
import { myDone, myProgress } from '@/server/my-progress';
import { networkOf } from '@/server/network';
import { createLimiter } from '@/server/rate-limit';
import { attempt } from '@/server/attempt';
import { library, questions } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';

const PAGE_SIZE = 20;
/** Ответов преподавателя над уроками: остальные — по ссылке в «Вопросах». */
const ANSWERS = 2;
/**
 * Поиск — самый тяжёлый запрос сайта. Вошедшего считаем по нему самому, гостя — по
 * сети, с запасом: за одним адресом бывает и мечеть с общим Wi-Fi. Счёт — только в
 * памяти процесса.
 */
const limiter = createLimiter(120, 60_000);

type Props = { searchParams: Promise<{ q?: string | string[]; page?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { q } = await searchParams;
  const title = (await getTranslations('app'))('search');
  // результаты поиска не индексируем: это не самостоятельные страницы
  return {
    title: typeof q === 'string' && q ? `${q.slice(0, 60)} — ${title}` : title,
    robots: { index: false },
  };
}

export default async function SearchPage({ searchParams }: Props) {
  const params = await searchParams;
  const query = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 100);
  const page = parsePage(params.page);
  const [t, tApp, ctx, site, user] = await Promise.all([
    getTranslations('search'),
    getTranslations('app'),
    getTextContext(),
    getSite(),
    currentUser(),
  ]);
  // подсказка про палочку нужна только сайтам с чеченским языком
  const chechen = site['site.locales'].enabled.includes('ce');
  const tooOften =
    query !== '' && limiter.take(user?.userId ?? networkOf(ipFrom(await headers()))) !== true;
  const result =
    query && !tooOften ? await library().search(query, { page, pageSize: PAGE_SIZE }) : null;
  // «намаз» чаще ищут ради ответа: без него поиск говорил «ничего не нашлось»
  const asked = (
    await attempt('search: questions', async () => (await questions().intake()).module, false)
  ).value;
  const answers =
    query && asked && !tooOften && page === 1
      ? (
          await attempt('search: answers', () => questions().publicList({ query }), {
            items: [],
            total: 0,
          })
        ).value
      : { items: [], total: 0 };
  const lessons = result ? await library().withCycles(result.items) : [];
  const done = result ? await myDone(result.collections) : null;
  const marks = result ? await myProgress(result.items.map((i) => i.slug)) : null;
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  if (page > pages && !tooOften) notFound();

  return (
    <div data-wide="" className="flex flex-col gap-5">
      <h1 className="font-serif text-3xl font-bold">{tApp('search')}</h1>
      <form role="search" action="/search" className="flex flex-col gap-2">
        <label htmlFor="q" className="font-semibold">
          {t('label')}
        </label>
        <div className="flex gap-2">
          <input
            id="q"
            name="q"
            type="search"
            defaultValue={query}
            // пришли искать: клавиатура открывается сразу, без лишнего касания
            autoFocus={query === ''}
            placeholder={t('placeholder')}
            maxLength={100}
            enterKeyHint="search"
            autoComplete="off"
            aria-describedby="q-hint"
            className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4 text-ink placeholder:text-ink-2"
          />
          <button
            type="submit"
            aria-label={t('button')}
            className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-on-accent"
          >
            <Icon name="search" />
          </button>
        </div>
        <p id="q-hint" className="text-sm text-ink-2">
          {t('hint')}
          {asked ? ` ${t('hintAnswers')}` : null}
          {chechen ? ` ${t('hintPalochka')}` : null}
        </p>
      </form>

      {tooOften ? (
        <p role="alert" className="rounded-2xl border border-line bg-surface p-5">
          {t('tooOften')}
        </p>
      ) : null}
      {result ? (
        <section aria-live="polite" className="flex flex-col gap-5">
          {result.total === 0 && result.collections.length === 0 && answers.total === 0 ? (
            <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
              {t('nothing', { query })}
            </p>
          ) : (
            <>
              {result.collections.length > 0 ? (
                <>
                  <h2 className="font-serif text-xl font-bold">{t('playlists')}</h2>
                  <CollectionGrid items={result.collections} ctx={ctx} done={done} />
                </>
              ) : null}
              {answers.total > 0 ? (
                <>
                  <h2 className="font-serif text-xl font-bold">{t('answers')}</h2>
                  <AnswerCards items={answers.items.slice(0, ANSWERS)} />
                  {answers.total > ANSWERS ? (
                    <Link
                      href={`/questions?${new URLSearchParams({ q: query })}#answers`}
                      className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
                    >
                      {t('allAnswers', { count: answers.total })}
                    </Link>
                  ) : null}
                </>
              ) : null}
              {result.total > 0 ? (
                <>
                  <h2 className="font-serif text-xl font-bold">{t('lessons')}</h2>
                  <p className="text-ink-2">{t('found', { count: result.total })}</p>
                  <ItemList cards items={lessons} ctx={ctx} progress={marks} />
                  <Pagination
                    page={page}
                    pages={pages}
                    href={(p) =>
                      `/search?${new URLSearchParams({ q: query, ...(p > 1 ? { page: String(p) } : {}) })}`
                    }
                  />
                </>
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
