import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { Activities, ActivitiesLink } from '@/components/activities';
import { AttachmentList } from '@/components/attachment-list';
import { Back } from '@/components/back';
import { Icon } from '@/components/icons';
import { Cover, ItemList, Pagination } from '@/components/library';
import { EditLink } from '@/components/edit-link';
import { ListStart } from '@/components/list-start';
import Link from '@/components/link';
import { FollowButton } from '@/components/notify/follow-button';
import { listPlace } from '@/lib/list-place';
import { matchesSearch } from '@/lib/search-text';
import { loginHref } from '@/lib/return-to';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { myProgress } from '@/server/my-progress';
import { notifyActor } from '@/server/notifications';
import { library, notifications } from '@/server/services';
import { attempt } from '@/server/attempt';
import { episodeSince } from '@/server/library';
import { parsePage, safeDecode } from '@/lib/format';
import { getSiteText, getTextContext, newEpisodeSince } from '@/server/site-config';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ page?: string | string[]; q?: string | string[] }>;
};

/** Длинные циклы — частями: тысяча карточек разом — это больше мегабайта. */
const PAGE_SIZE = 100;
/** С какой длины плейлиста нужен поиск: короткий виден и так. */
const SEARCH_FROM = 13;

const getCollection = cache(async (slug: string) => {
  const decoded = safeDecode(slug);
  return decoded ? library().collection(decoded) : null;
});

/** Есть ли у серии своё аудио — тогда у неё есть лента подкаста. */
const hasPodcast = cache((slug: string) => library().hasPodcast(slug));

async function load({ params }: Props) {
  const collection = await getCollection((await params).slug);
  if (!collection) notFound();
  return collection;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const col = await load(props);
  const ctx = await getTextContext();
  const title = pickText(col.title, ctx.locale, ctx.main);
  const cover = col.cover;
  const { name: siteName } = await getSiteText(ctx.locale);
  // без описания поисковики берут случайный текст со страницы: даём короткое своё
  const t = await getTranslations('lectures');
  const description =
    pickText(col.description, ctx.locale, ctx.main) ||
    t('metaDescriptionList', { title, count: col.items.length, site: siteName });
  return {
    title,
    description,
    alternates: {
      canonical: `/p/${col.slug}`,
      ...((await hasPodcast(col.slug))
        ? { types: { 'application/rss+xml': `/feeds/s/${col.slug}.xml` } }
        : {}),
    },
    openGraph: {
      title,
      description,
      siteName,
      locale: ctx.locale,
      url: `/p/${col.slug}`,
      ...(cover ? { images: [{ url: cover }] } : {}),
    },
  };
}

export default async function PlaylistPage(props: Props) {
  const col = await load(props);
  const ctx = await getTextContext();
  const t = await getTranslations('lectures');
  const description = pickText(col.description, ctx.locale, ctx.main);
  const params = await props.searchParams;
  const searchable = col.items.length >= SEARCH_FROM;
  const query = (searchable && typeof params.q === 'string' ? params.q : '').trim().slice(0, 100);
  // номер урока — его место в плейлисте, а не в найденном; по номеру тоже ищут
  const numbered = col.items.map((item, i) => ({ ...item, number: i + 1 }));
  const found = query
    ? numbered.filter(
        (i) =>
          String(i.number) === query ||
          Object.values(i.title).some((title) => matchesSearch(title, query)),
      )
    : numbered;
  const page = parsePage(params.page);
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  if (page > pages) notFound();
  const offset = (page - 1) * PAGE_SIZE;
  const items = found.slice(offset, offset + PAGE_SIZE);
  const user = await currentUser();
  const canEdit = isAllowed(user, 'content.edit');
  // «Следить»: вошедшему — кнопка (и дойдёт ли весть о новом уроке), гостю — вход
  const follow = user
    ? await attempt(
        'playlist: follow',
        () => notifications().followState(notifyActor(user), col.id),
        null,
      )
    : null;
  // «Продолжить» — по всему плейлисту, а не по открытой его части; Shorts не продолжаем
  const lessons = col.items.flatMap((i, at) =>
    i.type === 'short'
      ? []
      : [{ slug: i.slug, number: at + 1, title: pickText(i.title, ctx.locale, ctx.main) }],
  );
  const marks = await myProgress(col.items.map((i) => i.slug));
  const place = listPlace(lessons, (slug) => marks?.get(slug));
  const tn = await getTranslations('notify');
  return (
    <div data-wide="" className="flex flex-col gap-5">
      {col.section ? (
        <div className="-mb-3">
          <Back href={`/lectures/${encodeURIComponent(col.section.key)}`}>
            <bdi>{pickText(col.section.label, ctx.locale, ctx.main)}</bdi>
          </Back>
        </div>
      ) : null}
      <div
        className={`grid gap-5 rounded-3xl border border-line bg-surface p-4 sm:p-5 ${
          col.cover
            ? 'sm:grid-cols-[minmax(14rem,2fr)_3fr] sm:items-center lg:grid-cols-[24rem_1fr] lg:gap-8'
            : 'sm:grid-cols-[auto_1fr]'
        }`}
      >
        {col.cover ? (
          <Cover src={col.cover} audio={col.kind === 'audio_series'} />
        ) : (
          // без картинки — только значок: пустая обложка занимала треть экрана
          <span className="grid size-16 place-items-center rounded-2xl bg-surface-2 text-accent">
            <Icon
              name={col.kind === 'audio_series' ? 'headphones' : 'library'}
              width={30}
              height={30}
            />
          </span>
        )}
        <div className="flex min-w-0 flex-col gap-3">
          {col.isBook ? (
            <span className="text-sm font-semibold text-accent">{t('book')}</span>
          ) : null}
          <h1 className="font-serif text-2xl leading-tight font-bold lg:text-3xl">
            <bdi>{pickText(col.title, ctx.locale, ctx.main)}</bdi>
          </h1>
          <p className="text-ink-2">
            <bdi>{t('lessonsCount', { count: col.items.length })}</bdi>
          </p>
          {lessons.length > 1 ? (
            <ListStart listSlug={col.slug} place={place} lessons={user ? null : lessons} />
          ) : null}
          {follow?.value ? (
            <FollowButton id={col.id} following={follow.value.following} off={follow.value.off} />
          ) : user ? null : (
            // гостю — ссылка на вход и видимая строка, зачем входить
            <div className="flex flex-col gap-2">
              <Link
                href={loginHref(`/p/${col.slug}`)}
                aria-describedby="follow-login"
                className="flex min-h-12 items-center gap-2 self-start rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold wrap-anywhere hover:border-accent"
              >
                <Icon name="bell" />
                {tn('follow')}
              </Link>
              <p id="follow-login" className="text-sm text-ink-2 wrap-anywhere">
                {tn('loginToFollow')}
              </p>
            </div>
          )}
          {canEdit ? <EditLink href={`/studio/playlists/${col.id}`} /> : null}
          {(await hasPodcast(col.slug)) ? (
            <a
              href={`/feeds/s/${col.slug}.xml`}
              type="application/rss+xml"
              className="inline-flex min-h-11 items-center gap-2 self-start text-accent underline underline-offset-4"
            >
              <Icon name="rss" width={18} height={18} />
              {t('podcast')}
            </a>
          ) : null}
        </div>
      </div>
      {description ? <p className="whitespace-pre-line">{description}</p> : null}
      <AttachmentList items={col.attachments} ctx={ctx} />
      {/* сами опросы и тесты — под уроками: их проходят, когда послушали */}
      <ActivitiesLink place={{ kind: 'playlist', id: col.id }} />
      {searchable ? (
        <form role="search" action={`/p/${col.slug}#lessons`} className="flex flex-col gap-2">
          <label htmlFor="list-q" id="lessons" className="scroll-mt-24 font-semibold">
            {t('list.find')}
          </label>
          <div className="flex max-w-xl gap-2">
            <input
              id="list-q"
              name="q"
              type="search"
              defaultValue={query}
              placeholder={t('list.findHint')}
              maxLength={100}
              enterKeyHint="search"
              autoComplete="off"
              className="min-h-12 min-w-0 flex-1 rounded-xl border border-field bg-surface px-4 text-ink placeholder:text-ink-2"
            />
            <button
              type="submit"
              aria-label={t('list.findButton')}
              className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-on-accent"
            >
              <Icon name="search" />
            </button>
          </div>
          {query ? (
            <p role="status" className="flex flex-wrap items-center gap-x-4 text-ink-2">
              {found.length > 0
                ? t('list.found', { count: found.length })
                : t('list.nothing', { query })}
              <Link
                href={`/p/${col.slug}`}
                className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
              >
                {t('allInSeries', { count: col.items.length })}
              </Link>
            </p>
          ) : null}
        </form>
      ) : null}
      {found.length > 0 || !query ? (
        <ItemList
          cards
          items={items}
          ctx={ctx}
          numbered
          offset={offset}
          listSlug={col.slug}
          progress={marks}
          newSince={episodeSince(await newEpisodeSince(), col.createdAt)}
        />
      ) : null}
      <Pagination
        page={page}
        pages={pages}
        href={(p) => {
          const at = new URLSearchParams({
            ...(query ? { q: query } : {}),
            ...(p > 1 ? { page: String(p) } : {}),
          });
          return `/p/${col.slug}${at.size > 0 ? `?${at}` : ''}`;
        }}
      />
      <Activities place={{ kind: 'playlist', id: col.id }} here={`/p/${col.slug}`} />
    </div>
  );
}
