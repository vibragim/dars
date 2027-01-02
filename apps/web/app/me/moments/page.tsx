import type { Metadata } from 'next';
import Link from '@/components/link';
import { redirect } from 'next/navigation';
import { loginHref } from '@/lib/return-to';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { Back } from '@/components/back';
import { DeleteMoment } from '@/components/me/delete-moment';
import { formatDuration } from '@/lib/format';
import { currentUser } from '@/server/auth/cookies';
import { progress } from '@/server/services';
import { getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('me'))('moments'), robots: { index: false } };
}

export default async function MomentsPage() {
  const user = await currentUser();
  if (!user) redirect(loginHref('/me/moments'));
  const [t, ctx, moments] = await Promise.all([
    getTranslations('me'),
    getTextContext(),
    progress().listBookmarks(user.userId),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/me">{t('title')}</Back>
      </div>
      <h1 tabIndex={-1} className="font-serif text-3xl font-bold outline-none">
        {t('moments')}
      </h1>
      {moments.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
          {t('momentsEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {moments.map((m) => {
            const time = formatDuration(m.positionSec) ?? '0:00';
            return (
              <li
                key={m.id}
                className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface p-4"
              >
                <Link
                  href={`/l/${m.slug}?t=${m.positionSec}`}
                  className="flex min-w-[min(10rem,100%)] flex-1 flex-col gap-1"
                >
                  <span className="font-semibold leading-snug wrap-anywhere">
                    <bdi>{pickText(m.title, ctx.locale, ctx.main)}</bdi>
                  </span>
                  <span className="text-sm text-ink-2">
                    {t('momentAt', { time })}
                    {m.note ? (
                      <>
                        {' '}
                        · <bdi>{m.note}</bdi>
                      </>
                    ) : null}
                  </span>
                </Link>
                <DeleteMoment
                  id={m.id}
                  label={t('momentDelete')}
                  failedText={t('momentDeleteFailed')}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
