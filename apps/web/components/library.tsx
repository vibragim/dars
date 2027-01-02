import { getTranslations } from 'next-intl/server';
import { pickText, type Locale, type LocalizedText } from '@it/shared';
import { formatDuration } from '@/lib/format';
import { hasOwnNumber } from '@/lib/lesson-number';
import type { CollectionCard, ItemCard } from '@/server/library';
import type { Progress } from '@/server/progress';
import { Cover } from './cover';
import { Icon } from './icons';
import { KeepTabLink } from './lesson-tabs';
import Link from './link';
import { ProgressMark } from './progress-mark';

export { Cover };

type Ctx = { locale: Locale; main: Locale };
const text = (t: LocalizedText | null | undefined, { locale, main }: Ctx) =>
  pickText(t, locale, main);

const isNew = (at: Date | null, since: Date | null | undefined) =>
  since != null && at !== null && at >= since;

/** «Новая серия»: текст на акцентном фоне, не только цвет. */
async function NewBadge() {
  const t = await getTranslations('lectures');
  return (
    <span className="self-start rounded-full bg-accent px-2.5 py-0.5 text-sm font-semibold text-on-accent">
      {t('newBadge')}
    </span>
  );
}

export async function CollectionGrid({
  items,
  ctx,
  newSince,
  done,
}: {
  items: CollectionCard[];
  /** Сколько уроков просмотрел вошедший: адрес плейлиста → число. */
  done?: ReadonlyMap<string, number> | null;
  ctx: Ctx;
  /** Плейлисты с уроком новее этой даты получают бейдж «Новая серия». */
  newSince?: Date | null;
}) {
  const t = await getTranslations('lectures');
  if (items.length === 0) return <Empty />;
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4 lg:gap-x-5 lg:gap-y-8">
      {items.map((c) => (
        <li key={c.slug}>
          <Link href={`/p/${c.slug}`} className="group flex flex-col gap-2 rounded-2xl">
            <Cover src={c.cover} />
            {isNew(c.latestEpisodeAt, newSince) ? <NewBadge /> : null}
            <span className="line-clamp-3 font-semibold leading-snug group-hover:underline">
              <bdi>{text(c.title, ctx)}</bdi>
            </span>
            <span className="text-sm text-ink-2">
              {c.isBook ? `${t('book')} · ` : ''}
              <bdi>{t('lessonsCount', { count: c.itemCount })}</bdi>
            </span>
            <ListDone done={done?.get(c.slug) ?? 0} total={c.itemCount} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** «Просмотрено 14 из 86» под плейлистом, который человек уже начал. */
async function ListDone({ done, total }: { done: number; total: number }) {
  const t = await getTranslations('lectures');
  if (done === 0) return null;
  return done >= total ? (
    <span className="text-sm font-semibold text-success">✓ {t('list.allDone')}</span>
  ) : (
    <span className="text-sm text-accent">{t('list.done', { done, total })}</span>
  );
}

export async function ItemList({
  items,
  ctx,
  cards = false,
  numbered = false,
  offset = 0,
  current,
  listSlug,
  keepTab = false,
  progress,
  newSince,
}: {
  /** collection — плейлист карточки: подпись и ссылка ?list=. */
  items: Array<
    ItemCard & {
      position?: number;
      /** Номер в плейлисте, если показан не весь список подряд (поиск). */
      number?: number;
      collection?: { slug: string; title: LocalizedText } | null;
    }
  >;
  newSince?: Date | null;
  ctx: Ctx;
  /** На компьютере — сеткой по три, а не списком. */
  cards?: boolean;
  numbered?: boolean;
  /** Сколько уроков списка стоит до первого показанного. */
  offset?: number;
  /** Урок, который сейчас открыт. */
  current?: string;
  listSlug?: string;
  /** Список серии на странице урока: урок откроется на той же вкладке «Видео»/«Аудио». */
  keepTab?: boolean;
  /** Позиции вошедшего; без них отметки читаются с устройства. */
  progress?: ReadonlyMap<string, Omit<Progress, 'at'>> | null;
}) {
  const format = await getTranslations('lectures');
  if (items.length === 0) return <Empty />;
  // аудиосерия без картинок: большие пустые плитки с номером занимали пол-экрана
  const compact = numbered && items.every((i) => i.cover === null);
  return (
    <ol
      className={`flex flex-col ${compact ? 'gap-2' : 'gap-4'} ${
        cards ? `lg:grid lg:grid-cols-3 lg:gap-x-5 ${compact ? 'lg:gap-y-3' : 'lg:gap-y-8'}` : ''
      }`}
    >
      {items.map((item, index) => {
        const list = listSlug ?? item.collection?.slug;
        const title = text(item.title, ctx);
        const number = String(item.number ?? offset + index + 1);
        const LessonLink = keepTab ? KeepTabLink : Link;
        return (
          <li key={item.slug}>
            <LessonLink
              href={`/l/${item.slug}${list ? `?list=${list}` : ''}`}
              aria-current={item.slug === current ? 'page' : undefined}
              className={
                compact
                  ? 'group grid h-full grid-cols-[3rem_1fr] items-center gap-3 rounded-2xl border border-line bg-surface p-2.5 hover:border-accent aria-[current=page]:border-accent aria-[current=page]:bg-surface-2'
                  : `group grid grid-cols-[min(8.5rem,36vw)_1fr] items-start gap-3 rounded-2xl aria-[current=page]:-m-2 aria-[current=page]:bg-surface-2 aria-[current=page]:p-2 ${
                      cards ? 'lg:flex lg:flex-col lg:items-stretch' : ''
                    }`
              }
            >
              {compact ? (
                <span
                  aria-hidden="true"
                  className="grid size-12 place-items-center rounded-xl bg-surface-2 font-serif text-lg font-bold text-accent tabular-nums group-aria-[current=page]:bg-accent group-aria-[current=page]:text-on-accent"
                >
                  {number}
                </span>
              ) : (
                <Cover
                  src={item.cover}
                  badge={formatDuration(item.durationSec)}
                  audio={item.format === 'audio'}
                  number={numbered ? number : undefined}
                />
              )}
              <span className="flex min-w-0 flex-col gap-1">
                {isNew(item.publishedAt, newSince) ? <NewBadge /> : null}
                <span className="line-clamp-3 font-semibold leading-snug group-hover:underline">
                  {numbered && !hasOwnNumber(title) ? (
                    <span className="text-ink-2 tabular-nums">{number}. </span>
                  ) : null}
                  <bdi>{title}</bdi>
                </span>
                {/* видео — обычный вид урока, о нём не пишем; аудио подписываем */}
                {item.format === 'audio' ? (
                  <span className="text-sm text-ink-2">
                    {format('audio')}
                    {/* на обложке длительность уже есть */}
                    {compact && item.durationSec ? (
                      <>
                        {' · '}
                        <bdi className="tabular-nums">{formatDuration(item.durationSec)}</bdi>
                      </>
                    ) : null}
                  </span>
                ) : null}
                {item.collection ? (
                  <span className="line-clamp-1 text-sm text-ink-2">
                    <bdi>{text(item.collection.title, ctx)}</bdi>
                  </span>
                ) : null}
                <ProgressMark
                  slug={item.slug}
                  initial={progress?.get(item.slug) ?? null}
                  local={progress == null}
                />
              </span>
            </LessonLink>
          </li>
        );
      })}
    </ol>
  );
}

export function ShortsGrid({ items, ctx }: { items: ItemCard[]; ctx: Ctx }) {
  if (items.length === 0) return <Empty />;
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 lg:gap-5">
      {items.map((item) => (
        <li key={item.slug}>
          <Link href={`/l/${item.slug}`} className="group flex flex-col gap-2 rounded-2xl">
            <Cover src={item.cover} vertical />
            <span className="line-clamp-2 text-sm font-semibold leading-snug group-hover:underline">
              <bdi>{text(item.title, ctx)}</bdi>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export async function Pagination({
  page,
  pages,
  href,
}: {
  page: number;
  pages: number;
  href: (page: number) => string;
}) {
  const t = await getTranslations('lectures');
  if (pages <= 1) return null;
  const cls =
    'flex min-h-12 min-w-0 items-center gap-1 rounded-2xl border border-line bg-surface px-4 py-2 font-semibold';
  return (
    <nav aria-label={t('pagination')} className="flex flex-wrap items-center justify-between gap-3">
      {page > 1 ? (
        <Link href={href(page - 1)} rel="prev" className={cls}>
          <Icon name="chevronStart" className="rtl:-scale-x-100" />
          {t('prevPage')}
        </Link>
      ) : (
        <span />
      )}
      <span className="text-ink-2">{t('pageOf', { page, pages })}</span>
      {page < pages ? (
        <Link href={href(page + 1)} rel="next" className={cls}>
          {t('nextPage')}
          <Icon name="chevronEnd" className="rtl:-scale-x-100" />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

async function Empty() {
  const t = await getTranslations('lectures');
  return <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>;
}
