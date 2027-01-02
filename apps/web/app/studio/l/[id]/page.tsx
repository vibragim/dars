import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { z } from 'zod';
import { LessonPart } from '@/components/cabinet/lesson-part';
import { Back } from '@/components/cabinet/parts';
import { TrashButton } from '@/components/cabinet/trash-buttons';
import { Icon } from '@/components/icons';
import { ActivitiesPart } from '@/components/studio/activities-part';
import { AttachmentsEditor } from '@/components/studio/attachments-editor';
import { AudioLinkForm } from '@/components/studio/audio-link-form';
import { AutoRefresh } from '@/components/studio/lesson-actions';
import { EmbedPreview, PlayerForm } from '@/components/studio/lesson-edit-form';
import { LessonEditor } from '@/components/studio/lesson-editor';
import { ReplaceFile } from '@/components/studio/replace-file';
import { RetryProcessing } from '@/components/studio/retry-processing';
import { RETRYABLE } from '@/server/media-processing';
import { MediaBadge, SourceBadge } from '@/components/studio/status-badge';
import { formatDuration } from '@/lib/format';
import { lessonHref, lessonQueryString, queryFrom } from '@/lib/lesson-filter';
import { accessOf } from '@/lib/lesson-form';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { AUDIO_TYPES, coverFor, embedFor, ownCover } from '@/server/library';
import { MAX_ATTACHMENTS } from '@/server/attachments';
import { editorAttachments } from '@/server/attachments-view';
import { mediaDelayed } from '@/server/service-status';
import { attachments, db, lessonStats, storage, studio } from '@/server/services';
import { trashActor } from '@/server/trash-actor';
import { studioUser } from '@/server/studio-page';
import { getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

/**
 * Заголовок вкладки — название урока и «Кабинет», но только команде: название
 * черновика не должно уйти гостю. Остальным — просто «Кабинет».
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const cabinet = (await getTranslations('studio'))('title');
  const id = z.uuid().safeParse((await params).id);
  const user = await currentUser();
  if (!id.success || !isAllowed(user, 'content.edit')) {
    return { title: cabinet, robots: { index: false } };
  }
  const [item, ctx] = await Promise.all([studio().item(id.data), getTextContext()]);
  return {
    title: item ? `${pickText(item.title, ctx.locale, ctx.main)} · ${cabinet}` : cabinet,
    robots: { index: false },
  };
}

const KNOWN_ERRORS = new Set(['not_audio', 'too_long', 'worker_crashed', 'processing_failed']);
const PLATFORMS = new Set(['youtube', 'vk', 'rutube']);

export default async function StudioLessonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const user = await studioUser();
  const t = await getTranslations('studio');
  const te = await getTranslations('studio.edit');
  const tm = await getTranslations('studio.materials');
  const ta = await getTranslations('studio.audio');
  const tp = await getTranslations('cabinet.parts');
  if (!user) {
    return (
      <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
    );
  }
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  // из какого списка пришли: «Назад» и соседние уроки — из него же
  const query = queryFrom((await searchParams).from);
  const list = lessonQueryString(query);
  const [ctx, item, files, within, playlists, near] = await Promise.all([
    getTextContext(),
    studio().item(id.data),
    attachments().forStudio({ lessonId: id.data }),
    studio().playlistsOf([id.data]),
    studio().playlists(),
    studio().neighbours(id.data, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.collection ? { collectionId: query.collection } : {}),
      ...(query.outside && !query.collection ? { outside: true } : {}),
      ...(query.failed ? { failed: true } : {}),
      ...(query.q ? { query: query.q, inTitlesOfPlaylists: true } : {}),
    }),
  ]);
  if (!item) notFound();
  const choices = playlists.map((p) => ({
    id: p.id,
    kind: p.kind,
    title: pickText(p.title, ctx.locale, ctx.main),
  }));
  const media = item.media?.status ?? null;
  const inProgress = media === 'uploaded' || media === 'processing';
  const heard = item.status === 'published' ? await lessonStats().lesson(item.id) : null;
  const delayed = inProgress && (await mediaDelayed(db()));
  const canPublish = isAllowed(user, 'content.publish');
  const remover = trashActor(user);
  const canTrash =
    remover?.scope === 'all' ||
    (remover !== null && item.status === 'draft' && item.createdBy === user.userId);
  // опубликованное меняет только преподаватель (проверяет и сервер, и триггер БД)
  const canEdit = item.status !== 'published' || canPublish;
  const time = item.durationSec ? formatDuration(item.durationSec) : null;
  const platform = PLATFORMS.has(item.source) ? t(`platform.${item.source}`) : null;
  const watch =
    item.externalUrl ??
    (item.source === 'youtube' && item.externalId
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(item.externalId)}`
      : null);
  const embed = embedFor(item);
  const ownPlayer = embed && embed.provider !== 'youtube' ? embed : null;
  const title = pickText(item.title, ctx.locale, ctx.main);
  // плеер ставят видео с YouTube (вместо него) и аудиоуроку (рядом с аудио)
  const audioLesson = item.format === 'audio';
  const changesPlayer = audioLesson || (item.source === 'youtube' && item.format === 'video');
  // урок без своего файла готов, если есть чем показать (YouTube, VK, Rutube)
  // или что слушать (аудио в Telegram); свой файл — после обработки
  const video = item.source === 'youtube' || embed !== null;
  const ready = media === null ? video || item.audioLink !== null : media === 'ready';

  const own = ownCover(item.coverAssetId);
  const siteCover = coverFor(item);
  const played = embed ? t(`platform.${embed.provider}`) : null;
  const playerSrc = embed
    ? embed.provider === 'youtube'
      ? `https://www.youtube-nocookie.com/embed/${embed.videoId}?rel=0`
      : embed.src
    : null;
  const preview = (
    <>
      {playerSrc && played ? (
        <EmbedPreview
          key={playerSrc}
          src={playerSrc}
          platform={played}
          title={title}
          vertical={item.type === 'short'}
          cover={own ?? siteCover}
        />
      ) : null}
      {/* одна строка состояния на всё время: диктор скажет и когда файл станет готов */}
      {media !== null && item.status !== 'published' ? (
        <p
          role="status"
          className={
            inProgress
              ? 'rounded-2xl border border-line bg-surface p-5'
              : 'text-ink-2 empty:sr-only'
          }
        >
          {inProgress
            ? t(
                delayed
                  ? 'processingDelayed'
                  : canPublish
                    ? 'processingNote'
                    : 'processingNoteHelper',
              )
            : media === 'ready'
              ? t(canPublish ? 'fileReady' : 'fileReadyHelper')
              : ''}
        </p>
      ) : null}
      {inProgress ? <AutoRefresh /> : null}
      {media === 'failed' ? (
        <p role="alert" className="rounded-xl border border-danger p-4 text-danger">
          {t(
            `mediaErrors.${KNOWN_ERRORS.has(item.media?.error ?? '') ? item.media!.error : 'processing_failed'}` as 'mediaErrors.processing_failed',
          )}
        </p>
      ) : null}

      {media === 'failed' && RETRYABLE.some((e) => e === item.media?.error) ? (
        <RetryProcessing id={item.id} />
      ) : null}

      {media === 'failed' && item.status !== 'published' && storage() ? (
        <ReplaceFile id={item.id} />
      ) : null}

      {media === 'ready' ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold">{t(item.status === 'published' ? 'listen' : 'preview')}</h2>
          {/* у команды черновик открывается тем же адресом, что у слушателей после публикации */}
          <audio controls preload="metadata" src={`/media/audio/${item.slug}`} className="w-full" />
        </section>
      ) : null}

      {item.media?.name ? (
        <p className="text-sm break-all text-ink-2">{t('sourceFile', { name: item.media.name })}</p>
      ) : null}
      {watch && platform ? (
        <a
          href={watch}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {t('watchOnYoutube', { platform })}
          <span className="sr-only"> {t('newTab')}</span>
        </a>
      ) : null}

      {/* урок, где есть только аудио в Telegram: пост открывается отсюда, не листая вниз */}
      {media === null && item.audioLink ? (
        <a
          href={item.audioLink}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 self-start text-accent underline underline-offset-4"
        >
          {t('openPost')}
          <Icon name="external" width={16} height={16} />
          <span className="sr-only"> {ta('newTab')}</span>
        </a>
      ) : null}
      {!ready && media === null && AUDIO_TYPES.has(item.type) ? (
        // нечего показать и слушать: подсказываем, что добавить
        <p className="text-ink-2">{t('needsContent')}</p>
      ) : null}
      {heard ? (
        <p className="text-sm text-ink-2">
          {t('heard', { starts: heard.starts, finishes: heard.finishes })}
        </p>
      ) : null}
    </>
  );

  return (
    <div data-wide className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <Back href={`/studio/materials${list ? `?${list}` : ''}`}>{t('backToList')}</Back>
        <nav aria-label={t('siblings')} className="flex flex-wrap gap-x-5">
          {near.previous ? (
            <Link
              href={lessonHref(near.previous, list)}
              className="inline-flex min-h-11 items-center gap-1 text-accent underline-offset-4 hover:underline"
            >
              <Icon name="chevronStart" className="shrink-0 rtl:-scale-x-100" />
              {t('previousLesson')}
            </Link>
          ) : null}
          {near.next ? (
            <Link
              href={lessonHref(near.next, list)}
              className="inline-flex min-h-11 items-center gap-1 text-accent underline-offset-4 hover:underline"
            >
              {t('nextLesson')}
              <Icon name="chevronEnd" className="shrink-0 rtl:-scale-x-100" />
            </Link>
          ) : null}
        </nav>
      </div>
      <h1 className="font-serif text-2xl leading-tight font-bold wrap-anywhere">{title}</h1>
      <p
        id="lesson-state"
        tabIndex={-1}
        className="flex flex-wrap items-center gap-3 text-ink-2 outline-none"
      >
        <span>{t(`status.${item.status}`)}</span>
        {media ? <MediaBadge status={media} /> : null}
        <SourceBadge source={item.source} />
        {time ? <span>{t('duration', { time })}</span> : null}
      </p>
      <LessonEditor
        key={item.id}
        id={item.id}
        slug={item.slug}
        saved={{
          title: item.title[ctx.main] ?? '',
          description: item.description?.[ctx.main] ?? '',
          playlists: (within.get(item.id) ?? []).map((p) => p.id).sort(),
          access: accessOf(item.status),
        }}
        seen={item.seen}
        playlists={choices}
        canEdit={canEdit}
        canPublish={canPublish}
        canShow={ready}
        showHint={t(
          media !== null ? 'publishHint' : video ? 'publishYoutubeHint' : 'publishTelegramHint',
        )}
        cover={own}
        siteCover={siteCover}
        canCover={storage() !== null}
        preview={preview}
      >
        <section aria-labelledby="lesson-parts" className="flex flex-col gap-3">
          <div>
            <h2 id="lesson-parts" className="font-serif text-xl font-bold">
              {tp('heading')}
            </h2>
            <p className="text-ink-2">{tp('hint')}</p>
          </div>

          <LessonPart
            icon="play"
            title={tp('video')}
            // помощник поставил видео: преподаватель увидит его до показа слушателям
            open={audioLesson && ownPlayer !== null && item.status !== 'published'}
            state={embed ? t(`platform.${embed.provider}`) : tp(canEdit ? 'add' : 'none')}
            filled={embed !== null}
          >
            {!changesPlayer ? (
              <p className="text-ink-2">{tp('videoFixed')}</p>
            ) : canEdit ? (
              <PlayerForm
                id={item.id}
                audio={audioLesson}
                current={
                  ownPlayer
                    ? { platform: t(`platform.${ownPlayer.provider}`), src: ownPlayer.src }
                    : null
                }
                title={title}
                vertical={item.type === 'short'}
              />
            ) : (
              <p className="text-ink-2">
                {ownPlayer
                  ? te('playerCurrent', { platform: t(`platform.${ownPlayer.provider}`) })
                  : te(audioLesson ? 'videoNone' : 'playerNone')}
              </p>
            )}
          </LessonPart>

          {AUDIO_TYPES.has(item.type) ? (
            <LessonPart
              icon="headphones"
              title={tp('audio')}
              state={
                media !== null
                  ? t(`media.${media}`)
                  : item.audioLink
                    ? t('fromTelegram')
                    : tp(canEdit ? 'addTelegram' : 'none')
              }
              filled={media === 'ready' || (media === null && item.audioLink !== null)}
            >
              {/* аудио в Telegram — у урока без своего файла: свой файл слушатель слышит на сайте */}
              {media !== null ? (
                <p className="text-ink-2">{tp('audioFile')}</p>
              ) : (
                <>
                  {canEdit && !item.audioLink ? (
                    <p className="text-ink-2">
                      {tp('noFileHere')}{' '}
                      <Link
                        href="/studio/add"
                        className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
                      >
                        {tp('newAudio')}
                      </Link>
                    </p>
                  ) : null}
                  <AudioLinkForm
                    id={item.id}
                    current={item.audioLink}
                    canEdit={canEdit}
                    live={item.status === 'published'}
                    removable={item.status !== 'published' || video}
                  />
                </>
              )}
            </LessonPart>
          ) : null}

          <LessonPart
            icon="file"
            title={tp('files')}
            state={files.length > 0 ? tp('filesCount', { count: files.length }) : tp('add')}
            filled={files.length > 0}
          >
            <p className="text-ink-2">{tm('introLesson')}</p>
            {canPublish ? null : <p className="text-sm text-ink-2">{tm('helperNote')}</p>}
            <AttachmentsEditor
              owner={{ lessonId: item.id }}
              items={editorAttachments(files, user, ctx)}
              canPublish={canPublish}
              max={MAX_ATTACHMENTS}
              live={item.status === 'published'}
            />
          </LessonPart>

          <ActivitiesPart user={user} place={{ kind: 'lesson', id: item.id }} as="part" />
        </section>
        {canTrash ? <TrashButton kind="lesson" id={item.id} /> : null}
      </LessonEditor>
    </div>
  );
}
