import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { NoAccess, Row, Screen, SECONDARY } from '@/components/cabinet/parts';
import { Pagination } from '@/components/library';
import { IntakePanel } from '@/components/studio/questions/intake-panel';
import { longDate, parsePage } from '@/lib/format';
import { isAllowed } from '@/server/auth/authorize';
import { PAGE_SIZE, questionActor, type InboxItem, type InboxStatus } from '@/server/questions';
import { questionStaff, siteDate } from '@/server/questions-page';
import { questions } from '@/server/services';
import { getSite } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getTranslations('cabinet.questions'))('title'),
    robots: { index: false },
  };
}

const STATUSES = ['new', 'answered', 'rejected'] as const satisfies readonly InboxStatus[];

type Props = {
  searchParams: Promise<{
    status?: string | string[];
    page?: string | string[];
    q?: string | string[];
  }>;
};
/** Поле поиска — когда список уже не окинуть взглядом. */
const SEARCH_FROM = 6;

/** Входящие вопросы: новые (сначала давние), отвеченные, отклонённые. Автора не видно. */
export default async function StudioQuestionsPage({ searchParams }: Props) {
  const user = await questionStaff();
  const t = await getTranslations('cabinet.questions');
  if (!user) return <NoAccess title={t('title')} />;
  const params = await searchParams;
  const status = STATUSES.find((s) => s === params.status) ?? 'new';
  const page = parsePage(params.page);
  const query = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 100);
  const service = questions();
  const [inbox, state, site] = await Promise.all([
    service.inbox(questionActor(user), { status, page, query }),
    service.intake(),
    getSite(),
  ]);
  if (!inbox.ok) return <NoAccess title={t('title')} />;
  const pages = Math.max(1, Math.ceil(inbox.total / PAGE_SIZE));
  if (page > pages) notFound();
  const zone = site['site.time_zone'];
  const tabHref = (s: InboxStatus, p = 1) => {
    const sp = new URLSearchParams();
    if (s !== 'new') sp.set('status', s);
    if (query) sp.set('q', query);
    if (p > 1) sp.set('page', String(p));
    return sp.size > 0 ? `/studio/questions?${sp}` : '/studio/questions';
  };
  const answerLabel = (a: InboxItem['answer']) =>
    !a
      ? null
      : a.number === null
        ? t('private')
        : a.visibility === 'public'
          ? t('public', { number: String(a.number) })
          : t('withdrawn', { number: String(a.number) });

  return (
    <Screen title={t('title')} intro={t('intro')}>
      <IntakePanel
        open={state.open}
        until={state.until ? longDate(new Date(`${state.until}T00:00:00Z`), 'UTC', 'ru') : null}
        configured={state.configured}
        min={siteDate(zone, 1)}
        max={siteDate(zone, 365)}
      />

      <nav aria-label={t('tabs.label')}>
        <ul className="flex flex-wrap gap-2">
          {STATUSES.map((s) => {
            const active = s === status;
            return (
              <li key={s}>
                <Link
                  href={tabHref(s)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${
                    active
                      ? 'border-accent bg-accent text-on-accent'
                      : 'border-line bg-surface text-ink'
                  }`}
                >
                  {t(`tabs.${s}`)}
                  <span
                    className={`rounded-full px-2 text-xs ${active ? 'bg-on-accent text-accent' : 'bg-surface-2 text-ink-2'}`}
                  >
                    {inbox.counts[s]}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {status === 'new' ? <p className="text-sm text-ink-2">{t('settleHint')}</p> : null}

      {query || inbox.counts[status] >= SEARCH_FROM ? (
        <form role="search" action="/studio/questions" className="flex flex-col gap-2">
          <label htmlFor="q" className="font-semibold">
            {t('search.label')}
          </label>
          {status === 'new' ? null : <input type="hidden" name="status" value={status} />}
          <div className="flex gap-2">
            <input
              id="q"
              name="q"
              type="search"
              defaultValue={query}
              key={query}
              maxLength={100}
              autoComplete="off"
              enterKeyHint="search"
              className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4"
            />
            <button type="submit" className={SECONDARY}>
              {t('search.find')}
            </button>
          </div>
          {query ? (
            <p role="status" className="text-ink-2">
              {t('search.found', { count: inbox.total })}{' '}
              <Link
                href={status === 'new' ? '/studio/questions' : `/studio/questions?status=${status}`}
                className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
              >
                {t('search.reset')}
              </Link>
            </p>
          ) : null}
        </form>
      ) : null}

      {inbox.items.length === 0 ? (
        query ? null : (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
            {t(`empty.${status}`)}
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-3">
          {inbox.items.map((q) => {
            const answer = answerLabel(q.answer);
            return (
              <li key={q.id}>
                <Link
                  href={`/studio/questions/${q.id}`}
                  className="flex min-h-16 flex-col gap-2 rounded-2xl border border-line bg-surface p-4 hover:border-accent"
                >
                  <span dir="auto" className="line-clamp-3 wrap-anywhere">
                    {q.body}
                  </span>
                  <span className="text-sm text-ink-2">
                    {t('asked', { date: longDate(q.askedAt, zone, 'ru') })}
                    {answer ? ` · ${answer}` : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <Pagination page={page} pages={pages} href={(p) => tabHref(status, p)} />

      {isAllowed(user, 'question.answer') ? (
        <Row
          href="/studio/questions/topics"
          icon="tabs"
          title={t('topicsLink')}
          hint={t('topicsHint')}
        />
      ) : null}
    </Screen>
  );
}
