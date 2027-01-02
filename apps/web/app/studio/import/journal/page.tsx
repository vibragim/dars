import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { z } from 'zod';
import { ImportNav } from '@/components/studio/import-nav';
import { StudioNav } from '@/components/studio/studio-nav';
import { isAllowed } from '@/server/auth/authorize';
import { importJournal } from '@/server/import-journal';
import { db } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio.journal'))('title'), robots: { index: false } };
}

const querySchema = z.object({
  problems: z.literal('1').optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(1000).optional().catch(undefined),
});

/** Ссылка на ролик, которую журнал собрал сам из id (у ошибок импорта по ссылкам). */
const VIDEO_LINK = /^https:\/\/(www\.youtube\.com|rutube\.ru|vkvideo\.ru)\/[A-Za-z0-9/?=_&.-]+$/;

export default async function ImportJournalPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await studioUser();
  const t = await getTranslations('studio');
  const tj = await getTranslations('studio.journal');
  const ts = await getTranslations('studio.sync');
  if (!user || !isAllowed(user, 'import.manage')) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-serif text-3xl font-bold">{tj('title')}</h1>
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
      </div>
    );
  }
  const query = querySchema.parse(await searchParams);
  const problems = query.problems === '1';
  const page = query.page ?? 1;
  const [ctx, site, journal] = await Promise.all([
    getTextContext(),
    getSite(),
    importJournal(db(), { problems, page }),
  ]);
  const when = new Intl.DateTimeFormat('ru', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: site['site.time_zone'],
  });
  const text = (v: Parameters<typeof pickText>[0]) => pickText(v, ctx.locale, ctx.main);
  const message = (origin: string, code: string) => {
    const key = origin === 'links' ? `links.${code}` : null;
    if (key && tj.has(key)) return tj(key);
    return ts.has(`log.${code}`) ? ts(`log.${code}`) : code;
  };
  const href = (next: { problems?: boolean; page?: number }) => {
    const params = new URLSearchParams();
    if (next.problems ?? problems) params.set('problems', '1');
    const p = next.page ?? 1;
    if (p > 1) params.set('page', String(p));
    const qs = params.toString();
    return `/studio/import/journal${qs ? `?${qs}` : ''}`;
  };

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-serif text-3xl font-bold">{tj('title')}</h1>
      <p className="text-ink-2">{tj('intro')}</p>
      <StudioNav current="import" allowed={(p) => isAllowed(user, p)} />
      <ImportNav current="journal" />

      <nav aria-label={tj('filter')} className="flex flex-wrap gap-2">
        {[false, true].map((value) => (
          <Link
            key={String(value)}
            href={href({ problems: value })}
            aria-current={value === problems ? 'page' : undefined}
            className={`flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${
              value === problems
                ? 'border-accent bg-accent text-on-accent'
                : 'border-line bg-surface text-ink'
            }`}
          >
            {tj(value ? 'problems' : 'all')}
          </Link>
        ))}
      </nav>

      {journal.entries.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
          {tj(problems ? 'emptyProblems' : 'empty')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-2xl border border-line bg-surface">
          {journal.entries.map((j) => (
            <li key={j.id} className="flex flex-col gap-1 p-3 text-sm">
              <span className="flex flex-wrap gap-x-2">
                <span
                  className={
                    j.level === 'error'
                      ? 'font-semibold text-danger'
                      : j.level === 'warning'
                        ? 'font-semibold'
                        : 'text-success'
                  }
                >
                  {ts(`level.${j.level}`)}
                </span>
                <time className="text-ink-2" dateTime={j.createdAt.toISOString()}>
                  {when.format(j.createdAt)}
                </time>
                <span className="text-ink-2">
                  · {tj(j.origin === 'links' ? 'fromLinks' : 'fromSync')}
                  {j.collection ? (
                    <>
                      {' '}
                      · <bdi>{text(j.collection.title)}</bdi>
                    </>
                  ) : null}
                </span>
              </span>
              <span>{message(j.origin, j.code)}</span>
              {j.detail && VIDEO_LINK.test(j.detail) ? (
                <a
                  href={j.detail}
                  target="_blank"
                  rel="noopener noreferrer"
                  dir="ltr"
                  className="inline-flex min-h-11 items-center self-start break-all text-accent underline underline-offset-4"
                >
                  {j.detail}
                  <span className="sr-only"> {ts('newTab')}</span>
                </a>
              ) : j.detail ? (
                <span className="text-ink-2">
                  «<bdi>{j.detail}</bdi>»
                </span>
              ) : null}
              {j.lesson?.id ? (
                <Link
                  href={`/studio/l/${j.lesson.id}`}
                  className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
                >
                  {ts('openLesson')}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {page > 1 || journal.more ? (
        <nav aria-label={tj('pages')} className="flex flex-wrap gap-3">
          {page > 1 ? (
            <Link
              href={href({ page: page - 1 })}
              className="flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold"
            >
              {tj('newer')}
            </Link>
          ) : null}
          {journal.more ? (
            <Link
              href={href({ page: page + 1 })}
              className="flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold"
            >
              {tj('older')}
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
