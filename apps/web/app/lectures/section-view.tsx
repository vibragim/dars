import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { CollectionGrid, ItemList, Pagination, ShortsGrid } from '@/components/library';
import { myDone, myProgress } from '@/server/my-progress';
import { library } from '@/server/services';
import { getTextContext, newEpisodeSince } from '@/server/site-config';

const PAGE_SIZE = { videos: 24, shorts: 36, audio: 24 } as const;

/** Содержимое раздела «Лекций»; заголовок и полоса разделов — в layout.tsx. */
export async function SectionView({ sectionKey, page }: { sectionKey?: string; page: number }) {
  const ctx = await getTextContext();
  const t = await getTranslations('lectures');
  const sections = await library().sections();
  const section = sectionKey ? sections.find((s) => s.key === sectionKey) : sections[0];
  if (!section) {
    if (sectionKey) notFound();
    return null;
  }

  let body;
  if (section.kind === 'audio') {
    // сначала серии, ниже — уроки, загруженные «Без серии»: иначе их здесь не найти
    const pageSize = PAGE_SIZE.audio;
    const [series, { items, total }] = await Promise.all([
      library().collections(section.key),
      library().items(section.key, { page, pageSize, loose: true }),
    ]);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) notFound();
    body = (
      <>
        {series.length > 0 || total === 0 ? (
          <CollectionGrid
            items={series}
            ctx={ctx}
            newSince={await newEpisodeSince()}
            done={await myDone(series)}
          />
        ) : null}
        {total > 0 ? (
          <section aria-labelledby="loose" className="flex flex-col gap-4">
            <h2
              id="loose"
              className={series.length > 0 ? 'font-serif text-xl font-bold' : 'sr-only'}
            >
              {t('looseAudio')}
            </h2>
            <ItemList
              cards
              items={items}
              ctx={ctx}
              progress={await myProgress(items.map((i) => i.slug))}
            />
          </section>
        ) : null}
        <Pagination
          page={page}
          pages={pages}
          href={(p) => `/lectures/${section.key}${p > 1 ? `?page=${p}` : ''}`}
        />
      </>
    );
  } else if (section.kind === 'playlists') {
    const lists = await library().collections(section.key);
    body = (
      <CollectionGrid
        items={lists}
        ctx={ctx}
        newSince={await newEpisodeSince()}
        done={await myDone(lists)}
      />
    );
  } else {
    const pageSize = PAGE_SIZE[section.kind];
    const { items, total } = await library().items(section.key, { page, pageSize });
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const marks = section.kind === 'videos' ? await myProgress(items.map((i) => i.slug)) : null;
    if (page > pages) notFound();
    body = (
      <>
        {section.kind === 'shorts' ? (
          <ShortsGrid items={items} ctx={ctx} />
        ) : (
          <ItemList cards items={await library().withCycles(items)} ctx={ctx} progress={marks} />
        )}
        <Pagination
          page={page}
          pages={pages}
          href={(p) => `/lectures/${section.key}${p > 1 ? `?page=${p}` : ''}`}
        />
      </>
    );
  }

  return <div className="flex flex-col gap-5">{body}</div>;
}
