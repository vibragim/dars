import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { AddDialog } from '@/components/studio/add-dialog';
import { LessonList } from '@/components/cabinet/lesson-list';
import { Back } from '@/components/cabinet/parts';
import { LessonFilters } from '@/components/cabinet/lesson-filters';
import { Pagination } from '@/components/library';
import { StudioNav } from '@/components/studio/studio-nav';
import { Icon } from '@/components/icons';
import { isAllowed } from '@/server/auth/authorize';
import { lessonVersion } from '@/server/lesson-version';
import { storage, studio } from '@/server/services';
import { coverFor, ownCover } from '@/server/library';
import { formatDuration } from '@/lib/format';
import { lessonQueryString, parseLessonQuery } from '@/lib/lesson-filter';
import { studioUser } from '@/server/studio-page';
import { trashActor } from '@/server/trash-actor';
import { getSite, getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('materialsTitle'), robots: { index: false } };
}

const FILTER = { published: 'onSite', draft: 'drafts', archived: 'hiddenLessons' } as const;
const PAGE = 50;

export default async function MaterialsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await studioUser();
  const t = await getTranslations('studio');
  if (!user) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="min-w-0 font-serif text-3xl font-bold wrap-anywhere">
          {t('materialsTitle')}
        </h1>
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
      </div>
    );
  }
  const query = parseLessonQuery(await searchParams);
  const collection = query.collection ? await studio().collection(query.collection) : null;
  const outside = query.outside === '1' && collection === null;
  const failed = query.failed === '1';
  // «Все / На сайте / Черновики» — обычный список; остальное приходит по ссылкам
  const search = query.q || null;
  const narrowed = collection !== null || outside || failed;
  const filtered = query.status !== undefined || narrowed || search !== null;
  const canPublish = isAllowed(user, 'content.publish');
  const filter = {
    ...(query.status ? { status: query.status } : {}),
    ...(collection ? { collectionId: collection.id } : {}),
    ...(outside ? { outside: true } : {}),
    ...(failed ? { failed: true } : {}),
    // слова ищем и в названии плейлиста: «сира» найдёт и его уроки
    ...(search ? { query: search, inTitlesOfPlaylists: true } : {}),
  };
  const [ctx, site, playlists, items, total, waiting, loose] = await Promise.all([
    getTextContext(),
    getSite(),
    studio().playlists(),
    studio().list(filter, PAGE, (query.page - 1) * PAGE),
    studio().countLessons(filter),
    filtered ? Promise.resolve([]) : studio().draftCollections(),
    filtered ? Promise.resolve(0) : studio().outsideDrafts(),
  ]);
  const lists = await studio().playlistsOf(items.map((i) => i.id));
  const tl = await getTranslations('studio.playlists');
  const open = {
    status: query.status,
    collection: collection?.id,
    outside: outside ? ('1' as const) : undefined,
    failed: failed ? ('1' as const) : undefined,
    q: query.q,
    page: query.page,
  };
  const list = lessonQueryString(open);
  const href = (over: Partial<typeof open>) => {
    const qs = lessonQueryString({ ...open, page: 1, ...over });
    return `/studio/materials${qs ? `?${qs}` : ''}`;
  };
  const named = playlists.map((p) => ({
    id: p.id,
    kind: p.kind,
    title: pickText(p.title, ctx.locale, ctx.main),
  }));
  const remover = trashActor(user);
  const date = new Intl.DateTimeFormat('ru', {
    dateStyle: 'short',
    timeZone: site['site.time_zone'],
  });
  const collectionTitle = collection ? pickText(collection.title, ctx.locale, ctx.main) : null;
  const heading = collectionTitle
    ? t(query.status === 'draft' ? 'draftsOf' : 'lessonsOf', { title: collectionTitle })
    : outside
      ? t('outsideDraftsTitle')
      : failed
        ? t('failedTitle')
        : search
          ? t('foundFor', { query: search })
          : t(query.status ? FILTER[query.status] : 'allLessons');
  return (
    <div data-wide className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="min-w-0 font-serif text-3xl font-bold wrap-anywhere">
          {t('materialsTitle')}
        </h1>
        <AddDialog
          playlists={named}
          initialPlaylist={collection?.id ?? null}
          canPublish={canPublish}
          canFiles={storage() !== null}
          canLinks={isAllowed(user, 'import.manage')}
          locale={ctx.locale}
          main={ctx.main}
        />
      </div>
      <StudioNav current="lessons" allowed={(p) => isAllowed(user, p)} />
      <LessonFilters query={query} playlists={named} />
      {waiting.length > 0 || loose > 0 ? (
        <section aria-labelledby="import-drafts" className="flex flex-col gap-3">
          <h2 id="import-drafts" className="font-serif text-xl font-bold">
            {t('importDrafts')}
          </h2>
          <p className="text-ink-2">{t('importDraftsHint')}</p>
          <ul className="flex flex-col gap-2">
            {loose > 0 ? (
              <li>
                <Link
                  href="/studio/materials?status=draft&outside=1"
                  className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 rounded-2xl border border-line bg-surface px-4 py-3"
                >
                  <span className="font-semibold">{t('outsideDrafts')}</span>
                  <span className="text-sm text-ink-2">{t('draftsCount', { count: loose })}</span>
                </Link>
              </li>
            ) : null}
            {waiting.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/studio/materials?status=draft&collection=${c.id}`}
                  className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 rounded-2xl border border-line bg-surface px-4 py-3"
                >
                  <span className="font-semibold">{pickText(c.title, ctx.locale, ctx.main)}</span>
                  <span className="text-sm text-ink-2">
                    {t('draftsCount', { count: c.drafts })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="flex flex-col gap-2">
        <h2 className="font-serif text-xl font-bold">{heading}</h2>
        {total > 0 ? <p className="text-ink-2">{tl('lessons', { count: total })}</p> : null}
        {narrowed || search ? <Back href="/studio/materials">{t('back')}</Back> : null}
        {outside || failed ? null : (
          <nav aria-label={t('filter')} className="flex flex-wrap gap-2">
            {([undefined, 'published', 'draft', 'archived'] as const).map((status) => (
              <Link
                key={status ?? 'all'}
                href={href({ status })}
                aria-current={query.status === status ? 'page' : undefined}
                className={`flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${
                  query.status === status
                    ? 'border-accent text-accent'
                    : 'border-line bg-surface text-ink'
                }`}
              >
                {t(status ? FILTER[status] : 'all')}
              </Link>
            ))}
          </nav>
        )}
      </div>
      <LessonList
        key={href({ page: query.page })}
        canPublish={canPublish}
        empty={
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
            {!filtered
              ? t('emptyAll')
              : query.status === 'draft' && !search
                ? t('noDrafts')
                : t('emptyFiltered')}
          </p>
        }
        list={list}
        playlists={named}
        items={items.map((item) => ({
          id: item.id,
          slug: item.slug,
          title: pickText(item.title, ctx.locale, ctx.main),
          text: {
            title: item.title[ctx.main] ?? '',
            description: item.description?.[ctx.main] ?? '',
          },
          cover: ownCover(item.coverAssetId) ?? coverFor(item),
          audio: item.format === 'audio',
          time: formatDuration(item.durationSec),
          added: date.format(item.createdAt),
          canTrash:
            remover?.scope === 'all' ||
            (remover !== null && item.status === 'draft' && item.createdBy === user.userId),
          status: item.status,
          // в самом плейлисте его название у каждого урока ни к чему
          playlists: collection
            ? []
            : (lists.get(item.id) ?? []).map((p) => pickText(p.title, ctx.locale, ctx.main)),
          media: item.mediaStatus,
          seen: lessonVersion(item),
        }))}
      />
      {/* уроки страницы могли только что удалить: страница остаётся, с неё есть «Назад» */}
      <Pagination
        page={query.page}
        pages={Math.max(query.page, Math.ceil(total / PAGE))}
        href={(page) => href({ page })}
      />
      {remover ? (
        <Link
          href="/studio/trash"
          className="flex min-h-11 items-center gap-2 self-start text-accent underline-offset-4 hover:underline"
        >
          <Icon name="trash" />
          {t('trash')}
        </Link>
      ) : null}
    </div>
  );
}
