import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { Activities } from '@/components/activities';
import { AttachmentList, readableFiles } from '@/components/attachment-list';
import { Back } from '@/components/back';
import { EditLink } from '@/components/edit-link';
import { ItemList } from '@/components/library';
import { Icon } from '@/components/icons';
import { JsonLd } from '@/components/json-ld';
import { KeepTabLink, LessonTabs } from '@/components/lesson-tabs';
import { DoneButton } from '@/components/player/done-button';
import { AudioPlayer } from '@/components/player/audio-player';
import { LessonPlayer } from '@/components/player/lesson-player';
import { LessonShell } from '@/components/reader/lesson-shell';
import { TelegramAudio } from '@/components/telegram-audio';
import { formatDuration, parseStartTime, safeDecode } from '@/lib/format';
import type { LessonTab } from '@/lib/lesson-tab';
import { isAllowed } from '@/server/auth/authorize';
import { myProgress } from '@/server/my-progress';
import { currentUser } from '@/server/auth/cookies';
import { env } from '@/server/env';
import { AUDIO_TYPES } from '@/server/library';
import { library, progress } from '@/server/services';
import { getSite, getSiteText, getTextContext } from '@/server/site-config';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ t?: string; list?: string; autoplay?: string }>;
};

// Один запрос к БД на страницу: метаданные и сама страница берут урок отсюда.
const getLesson = cache(async (slug: string, list: string | undefined) => {
  const decoded = safeDecode(slug);
  return decoded ? library().lesson(decoded, list) : null;
});

async function load({ params, searchParams }: Props) {
  const [{ slug }, { list }] = await Promise.all([params, searchParams]);
  const lesson = await getLesson(slug, list);
  if (!lesson) notFound();
  return lesson;
}

/** Тип разметки: видео или аудио только у медиа-материалов. */
const MEDIA_TYPES = new Set(['lesson', 'short', 'live_recording']);

export async function generateMetadata(props: Props): Promise<Metadata> {
  const lesson = await load(props);
  const ctx = await getTextContext();
  const title = pickText(lesson.title, ctx.locale, ctx.main);
  const image = lesson.cover ?? undefined;
  const { name: siteName } = await getSiteText(ctx.locale);
  // без описания поисковики берут случайный текст со страницы: даём короткое своё
  const t = await getTranslations('lectures');
  const list = lesson.collection ? pickText(lesson.collection.title, ctx.locale, ctx.main) : '';
  const description =
    pickText(lesson.description, ctx.locale, ctx.main) ||
    (list
      ? t('metaDescription', { title, list, site: siteName })
      : t('metaDescriptionSingle', { title, site: siteName }));
  return {
    title,
    description,
    alternates: { canonical: `/l/${lesson.slug}` },
    openGraph: {
      type: lesson.format === 'video' ? 'video.other' : 'website',
      siteName,
      locale: ctx.locale,
      title,
      description,
      url: `/l/${lesson.slug}`,
      ...(image ? { images: [{ url: image }] } : {}),
    },
  };
}

/** ISO 8601 для Schema.org: 754 → PT12M34S. */
const isoDuration = (s: number) =>
  `PT${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}H` : ''}${Math.floor((s % 3600) / 60)}M${s % 60}S`;

export default async function LessonPage(props: Props) {
  const lesson = await load(props);
  const { t: tParam, autoplay } = await props.searchParams;
  const user = await currentUser();
  const saved = user
    ? ((await progress().forSlugs(user.userId, [lesson.slug])).get(lesson.slug) ?? null)
    : null;
  const ctx = await getTextContext();
  const t = await getTranslations('lectures');
  const title = pickText(lesson.title, ctx.locale, ctx.main);
  const description = pickText(lesson.description, ctx.locale, ctx.main);
  const start = tParam === undefined ? null : parseStartTime(tParam);
  const col = lesson.collection;
  const listQuery = col ? `?list=${col.slug}` : '';
  const base = env().APP_URL;
  const audio = lesson.format === 'audio' ? await library().audioFile(lesson.slug) : null;
  const next = col?.next
    ? {
        slug: col.next.slug,
        title: pickText(col.next.title, ctx.locale, ctx.main),
        listSlug: col.slug,
      }
    : null;

  // список, из которого урок: плейлист (та его страница, где урок стоит) или раздел
  const listHref = col
    ? `/p/${col.slug}${col.position > 100 ? `?page=${Math.ceil(col.position / 100)}` : ''}`
    : null;
  const back =
    col && listHref
      ? { href: listHref, title: col.title }
      : lesson.section
        ? {
            href: `/lectures/${encodeURIComponent(lesson.section.key)}`,
            title: lesson.section.label,
          }
        : null;

  const header = (
    <div className="flex flex-col gap-2">
      <h1 className="font-serif text-2xl leading-tight font-bold">
        <bdi>{title}</bdi>
      </h1>
      <p className="flex flex-wrap gap-x-3 text-ink-2">
        {col ? <span>{t('position', { position: col.position, total: col.total })}</span> : null}
        {lesson.durationSec ? (
          <span dir="ltr" className="tabular-nums">
            {formatDuration(lesson.durationSec)}
          </span>
        ) : null}
        {lesson.pageFrom && lesson.pageTo ? (
          <span>{t('bookPages', { from: lesson.pageFrom, to: lesson.pageTo })}</span>
        ) : null}
      </p>
      {isAllowed(user, 'content.edit') ? <EditLink href={`/studio/l/${lesson.id}`} /> : null}
    </div>
  );

  const series = col && col.total > 1;
  const artist = (await getSiteText(ctx.locale)).name;
  const artwork = `${(await getSite())['site.assets']}/icon-512.png`;

  // У лекции и записи эфира — вкладки «Видео» и «Аудио», обе всегда (ADR 0016).
  // Открытую выбирают сами вкладки по адресу (?tab=): без него — то, что есть,
  // из аудиосерии и у аудиоурока — «Аудио».
  const tabs = AUDIO_TYPES.has(lesson.type);
  const has: Record<LessonTab, boolean> = {
    video: lesson.embed !== null,
    audio: audio !== null || lesson.audioLink !== null,
  };
  // автозапуск следующей серии — только туда, где есть плеер: Telegram открывается ссылкой
  const playable: Record<LessonTab, boolean> = {
    video: lesson.embed !== null,
    audio: audio !== null,
  };
  const prefer: LessonTab =
    col?.kind === 'audio_series' || lesson.format === 'audio' ? 'audio' : 'video';
  // играет только плеер открытой вкладки и только один раз (takeAutoplay)
  const autostart = autoplay === '1';

  const empty = (text: string) => (
    <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{text}</p>
  );

  const videoPanel = (
    <>
      {lesson.embed ? (
        <LessonPlayer
          embed={lesson.embed}
          slug={lesson.slug}
          title={title}
          cover={lesson.cover}
          start={start}
          autoplay={autostart}
          userId={user?.userId ?? null}
          initial={saved}
          next={next && (tabs ? { ...next, tab: 'video' } : next)}
        >
          {header}
        </LessonPlayer>
      ) : (
        <>
          {empty(t(lesson.format === 'audio' ? 'noVideo' : 'noEmbed'))}
          {header}
        </>
      )}

      {lesson.embed?.provider === 'youtube' ? (
        <p className="text-sm text-ink-2">
          {t('youtubeNote')}{' '}
          {lesson.externalUrl ? (
            <a
              href={lesson.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 text-accent underline underline-offset-4"
            >
              {t('openOnYoutube')}
              <Icon name="external" width={16} height={16} />
            </a>
          ) : null}
        </p>
      ) : null}
    </>
  );

  // своё аудио (файл на сайте) важнее ссылки на Telegram
  const audioPanel = audio ? (
    <AudioPlayer
      slug={lesson.slug}
      title={title}
      src={`/media/audio/${lesson.slug}`}
      durationSec={audio.durationSec ?? lesson.durationSec}
      artist={artist}
      artwork={artwork}
      start={start}
      autoplay={autostart}
      userId={user?.userId ?? null}
      initial={saved}
      next={next && (tabs ? { ...next, tab: 'audio' } : next)}
    >
      {header}
    </AudioPlayer>
  ) : (
    <>
      {lesson.audioLink ? (
        <TelegramAudio href={lesson.audioLink}>
          {/* Telegram не сообщает, что урок дослушали: отмечает сам слушатель */}
          <DoneButton slug={lesson.slug} userId={user?.userId ?? null} initial={saved} />
        </TelegramAudio>
      ) : (
        empty(t('noAudio'))
      )}
      {header}
    </>
  );

  const seriesList = series ? (
    <section aria-labelledby="series" className="flex flex-col gap-4">
      <h2 id="series" className="font-serif text-xl font-bold">
        {t(col.kind === 'playlist' ? 'series' : 'seriesAudio')}
      </h2>
      <ItemList
        items={col.around.items}
        ctx={ctx}
        numbered
        offset={col.around.offset}
        current={lesson.slug}
        listSlug={col.slug}
        keepTab={tabs}
        progress={await myProgress(col.around.items.map((i) => i.slug))}
      />
      {listHref && col.total > col.around.items.length ? (
        <Link
          href={listHref}
          className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('allInSeries', { count: col.total })}
        </Link>
      ) : null}
    </section>
  ) : null;

  return (
    <LessonShell
      files={[
        ...readableFiles(lesson.attachments, ctx),
        ...readableFiles(col?.attachments ?? [], ctx),
      ]}
      aside={seriesList}
    >
      {back ? (
        <div className="-mb-3">
          <Back href={back.href}>
            <bdi>{pickText(back.title, ctx.locale, ctx.main)}</bdi>
          </Back>
        </div>
      ) : null}
      {tabs ? (
        <LessonTabs
          has={has}
          playable={playable}
          prefer={prefer}
          label={t('formatTabs')}
          names={{ video: t('video'), audio: t('audio') }}
          video={videoPanel}
          audio={audioPanel}
        />
      ) : audio ? (
        audioPanel
      ) : (
        videoPanel
      )}

      {/* материалы — сразу под плеером: их открывают, чтобы читать вместе с лекцией */}
      <AttachmentList items={lesson.attachments} ctx={ctx} reading />
      {col ? (
        <AttachmentList
          items={col.attachments}
          ctx={ctx}
          reading
          heading={{ id: 'list-materials', text: t('materials.ofPlaylist') }}
        />
      ) : null}

      {description ? <p className="whitespace-pre-line">{description}</p> : null}

      <Activities
        place={{ kind: 'lesson', id: lesson.id }}
        here={`/l/${lesson.slug}${listQuery}`}
      />

      {col && (col.prev || col.next) ? (
        <nav aria-label={t('allLessons')} className="grid grid-cols-2 gap-3">
          {col.prev ? (
            <KeepTabLink
              href={`/l/${col.prev.slug}${listQuery}`}
              rel="prev"
              className="flex min-h-14 flex-col justify-center rounded-2xl border border-line bg-surface p-3 only:max-sm:col-span-2"
            >
              <span className="flex items-center gap-1 text-sm text-ink-2">
                <Icon name="chevronStart" width={16} height={16} className="rtl:-scale-x-100" />
                {t('prev')}
              </span>
              <span className="line-clamp-2 font-semibold">
                <bdi>{pickText(col.prev.title, ctx.locale, ctx.main)}</bdi>
              </span>
            </KeepTabLink>
          ) : null}
          {col.next ? (
            <KeepTabLink
              href={`/l/${col.next.slug}${listQuery}`}
              rel="next"
              className="flex min-h-14 flex-col justify-center rounded-2xl border border-line bg-surface p-3 text-end only:max-sm:col-span-2 sm:col-start-2"
            >
              <span className="flex items-center justify-end gap-1 text-sm text-ink-2">
                {t('next')}
                <Icon name="chevronEnd" width={16} height={16} className="rtl:-scale-x-100" />
              </span>
              <span className="line-clamp-2 font-semibold">
                <bdi>{pickText(col.next.title, ctx.locale, ctx.main)}</bdi>
              </span>
            </KeepTabLink>
          ) : null}
        </nav>
      ) : null}
      {MEDIA_TYPES.has(lesson.type) && lesson.format ? (
        <JsonLd
          data={{
            '@context': 'https://schema.org',
            '@type': lesson.format === 'audio' ? 'AudioObject' : 'VideoObject',
            name: title,
            description: description || title,
            url: `${base}/l/${lesson.slug}`,
            isFamilyFriendly: true,
            ...(lesson.cover ? { thumbnailUrl: `${base}${lesson.cover}` } : {}),
            ...(lesson.publishedAt ? { uploadDate: lesson.publishedAt.toISOString() } : {}),
            ...(lesson.durationSec ? { duration: isoDuration(lesson.durationSec) } : {}),
            ...(audio
              ? { contentUrl: `${base}/media/audio/${lesson.slug}`, encodingFormat: 'audio/mp4' }
              : {}),
            // у аудиоурока встроенный плеер — видео, к AudioObject он не относится
            ...(lesson.format === 'audio'
              ? {}
              : lesson.embed?.provider === 'youtube'
                ? { embedUrl: `https://www.youtube-nocookie.com/embed/${lesson.embed.videoId}` }
                : lesson.embed
                  ? { embedUrl: lesson.embed.src }
                  : {}),
          }}
        />
      ) : null}
    </LessonShell>
  );
}
