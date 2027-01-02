import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { formatLocale } from '@/i18n/messages';
import { lastDay, toPollJson } from '@/lib/poll-view';
import { loginHref } from '@/lib/return-to';
import { currentUser } from '@/server/auth/cookies';
import type { Place } from '@/server/places';
import type { PollView } from '@/server/polls';
import { getSite, getTextContext } from '@/server/site-config';
import { PollCard } from './poll-card';

/** Ссылка на урок или плейлист опроса и теста: «К уроку «…»». */
export async function placeLink(
  place: Place | null,
): Promise<{ href: string; label: string } | null> {
  if (!place) return null;
  const [t, ctx] = await Promise.all([getTranslations('places'), getTextContext()]);
  const title = pickText(place.title, ctx.locale, ctx.main);
  return place.kind === 'lesson'
    ? { href: `/l/${place.slug}`, label: t('lesson', { title }) }
    : { href: `/p/${place.slug}`, label: t('playlist', { title }) };
}

/** Опрос на странице сайта: срок по поясу сайта, вход с возвратом сюда. */
export async function PollBlock({
  poll,
  here,
  level = 2,
  pinned = false,
  showPlace = true,
}: {
  poll: PollView;
  /** Адрес этой страницы: после входа гость вернётся сюда. */
  here: string;
  level?: 1 | 2 | 3;
  pinned?: boolean;
  /** На странице самого урока ссылка на него не нужна. */
  showPlace?: boolean;
}) {
  const [site, ctx, user] = await Promise.all([getSite(), getTextContext(), currentUser()]);
  // тексты на чеченском пока русские: и даты — по-русски (i18n/messages.ts)
  const until =
    poll.open && poll.closesAt
      ? lastDay(poll.closesAt, site['site.time_zone'], formatLocale(ctx.locale))
      : null;
  return (
    <PollCard
      poll={toPollJson(poll)}
      signedIn={user !== null}
      loginHref={loginHref(here)}
      until={until}
      place={showPlace ? await placeLink(poll.place) : null}
      level={level}
      pinned={pinned}
    />
  );
}
