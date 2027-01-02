import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { isAllowed } from '@/server/auth/authorize';
import { lessonStats, studio } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.stats'))('title'), robots: { index: false } };
}

/** Что слушают: сколько раз урок начали и дослушали за 30 дней, без имён. */
export default async function StatsPage() {
  const user = await studioUser('analytics.view');
  const t = await getTranslations('cabinet.stats');
  if (!user) return <NoAccess title={t('title')} />;
  const [ctx, rows] = await Promise.all([getTextContext(), lessonStats().top()]);
  const lists = await studio().playlistsOf(rows.map((r) => r.id));
  const tn = await getTranslations('cabinet.nav');
  // помощник видит числа, но остального кабинета у него нет: ни «Сегодня», ни уроков
  const cabinet = isAllowed(user, 'content.edit');
  const row = 'flex flex-col gap-1 rounded-2xl border border-line bg-surface p-4';
  return (
    <Screen
      title={t('title')}
      intro={t('intro')}
      back={
        cabinet
          ? { href: '/studio', label: tn('today') }
          : { href: '/me', label: (await getTranslations('me'))('title') }
      }
    >
      {rows.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((r) => {
            const content = (
              <>
                <span className="font-semibold">
                  <bdi>{pickText(r.title, ctx.locale, ctx.main)}</bdi>
                </span>
                {lists.has(r.id) ? (
                  <span className="line-clamp-1 text-sm text-ink-2">
                    <bdi>{pickText(lists.get(r.id)![0]!.title, ctx.locale, ctx.main)}</bdi>
                  </span>
                ) : null}
                <span className="text-sm text-ink-2">
                  {t('numbers', { starts: r.starts, finishes: r.finishes })}
                </span>
              </>
            );
            return (
              <li key={r.id}>
                {cabinet ? (
                  <Link href={`/studio/l/${r.id}`} className={`${row} hover:border-accent`}>
                    {content}
                  </Link>
                ) : (
                  <div className={row}>{content}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Screen>
  );
}
