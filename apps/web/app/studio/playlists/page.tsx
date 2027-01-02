import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Cover } from '@/components/cover';
import { Icon } from '@/components/icons';
import { ShowPlaylist } from '@/components/cabinet/show-playlist';
import { StudioNav } from '@/components/studio/studio-nav';
import { isAllowed } from '@/server/auth/authorize';
import { studio } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio.playlists'))('title'), robots: { index: false } };
}

/** Плейлисты и аудиосерии по разделам «Лекций»: идёт цикл или завершён. */
export default async function PlaylistsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const search = (typeof q === 'string' ? q : '').trim().slice(0, 100);
  const user = await studioUser();
  const t = await getTranslations('studio');
  const tp = await getTranslations('studio.playlists');
  if (!user) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-serif text-3xl font-bold">{tp('title')}</h1>
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
      </div>
    );
  }
  const [ctx, site, everything] = await Promise.all([
    getTextContext(),
    getSite(),
    studio().playlists(),
  ]);
  // плейлистов десятки, поэтому ищем прямо в полученном списке; ё и регистр не важны
  const plain = (text: string) => text.toLowerCase().replaceAll('ё', 'е');
  const list = search
    ? everything.filter((c) =>
        Object.values(c.title).some((title) => plain(title).includes(plain(search))),
      )
    : everything;
  const date = new Intl.DateTimeFormat('ru', {
    dateStyle: 'long',
    timeZone: site['site.time_zone'],
  });
  // список уже упорядочен по разделам: соседние циклы одного раздела — одна группа
  const groups: Array<{ key: string; label: string; items: typeof list }> = [];
  for (const c of list) {
    const key = c.sectionId ?? 'none';
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(c);
    else {
      const label = c.section ? pickText(c.section, ctx.locale, ctx.main) : tp('noSection');
      groups.push({ key, label, items: [c] });
    }
  }
  const canPublish = isAllowed(user, 'content.publish');
  const grouped = groups.length > 1;
  const Title = grouped ? 'h3' : 'h2';
  return (
    <div data-wide="" className="flex flex-col gap-5">
      <h1 className="font-serif text-3xl font-bold">{tp('title')}</h1>
      <p className="max-w-3xl text-ink-2">{tp('intro')}</p>
      <StudioNav current="playlists" allowed={(p) => isAllowed(user, p)} />
      {isAllowed(user, 'content.edit') ? (
        <Link href="/studio/playlists/new" className={`${PRIMARY} self-start`}>
          <Icon name="plus" className="me-2" />
          {tp('new')}
        </Link>
      ) : null}
      {everything.length > 5 || search ? (
        <form role="search" className="flex max-w-3xl items-end gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <label htmlFor="q" className="font-semibold">
              {tp('search')}
            </label>
            <input
              id="q"
              name="q"
              type="search"
              defaultValue={search}
              maxLength={100}
              autoComplete="off"
              className="min-h-12 min-w-0 rounded-xl border border-field bg-surface px-4"
            />
          </div>
          <button type="submit" className={SECONDARY}>
            {t('find')}
          </button>
        </form>
      ) : null}
      {list.length === 0 && search ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
          {tp('nothingFound')}
        </p>
      ) : list.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{tp('empty')}</p>
      ) : (
        groups.map((group) => (
          <section key={group.key} className="flex flex-col gap-3">
            {grouped ? (
              <h2 className="font-serif text-xl font-bold">
                <bdi>{group.label}</bdi>
              </h2>
            ) : null}
            <ul className="grid gap-3 lg:grid-cols-2">
              {group.items.map((c) => {
                const title = pickText(c.title, ctx.locale, ctx.main);
                return (
                  <li
                    key={c.id}
                    className="grid grid-cols-[min(7rem,28vw)_1fr] items-start gap-x-4 gap-y-3 rounded-2xl border border-line bg-surface p-3 sm:grid-cols-[10rem_1fr]"
                  >
                    {/* ссылка — название рядом: вторая такая же мешала бы диктору */}
                    <Cover src={c.cover} audio={c.kind === 'audio_series'} />
                    <div className="flex min-w-0 flex-col">
                      <Title className="font-semibold">
                        <Link
                          href={`/studio/playlists/${c.id}`}
                          className="inline-flex min-h-11 items-center leading-snug text-accent underline underline-offset-4 wrap-anywhere"
                        >
                          <bdi>{title}</bdi>
                        </Link>
                      </Title>
                      <p className="text-sm text-ink-2">
                        {tp(`kind.${c.kind}`)} ·{' '}
                        <Link
                          href={`/studio/materials?collection=${c.id}`}
                          className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
                        >
                          {tp('lessons', { count: c.lessons })}
                          <span className="sr-only"> «{title}»</span>
                        </Link>{' '}
                        ·{' '}
                        {c.status === 'published' && c.live === 0
                          ? tp('emptyHidden')
                          : t(`status.${c.status}`)}
                      </p>
                      <p className="text-sm font-semibold">
                        {c.finishedAt
                          ? tp('finishedOn', { date: date.format(c.finishedAt) })
                          : tp('ongoing')}
                      </p>
                    </div>
                    {c.status !== 'published' && canPublish ? (
                      <div className="col-span-full">
                        <ShowPlaylist id={c.id} title={title} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
