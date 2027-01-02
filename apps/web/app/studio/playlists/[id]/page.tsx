import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { z } from 'zod';
import { Back } from '@/components/cabinet/parts';
import { AddToPlaylist, CoverForm, PlaylistItems } from '@/components/cabinet/playlist-tools';
import { ShowPlaylist } from '@/components/cabinet/show-playlist';
import { TrashButton } from '@/components/cabinet/trash-buttons';
import { Icon } from '@/components/icons';
import { ActivitiesPart } from '@/components/studio/activities-part';
import { AttachmentsEditor } from '@/components/studio/attachments-editor';
import { CycleToggle } from '@/components/studio/cycle-toggle';
import { LessonEditForm } from '@/components/studio/lesson-edit-form';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { MAX_ATTACHMENTS } from '@/server/attachments';
import { editorAttachments } from '@/server/attachments-view';
import { attachments, library, playlistEditor, storage, studio } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

/** Заголовок вкладки — название плейлиста, но только команде: черновик не должен утечь гостю. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const fallback = (await getTranslations('studio.playlists'))('title');
  const id = z.uuid().safeParse((await params).id);
  const user = await currentUser();
  if (!id.success || !isAllowed(user, 'content.edit')) {
    return { title: fallback, robots: { index: false } };
  }
  const [[playlist], ctx] = await Promise.all([
    studio().playlists({ id: id.data }),
    getTextContext(),
  ]);
  // «… · Кабинет»: во вкладках браузера кабинет не путается с тем же плейлистом на сайте
  const cabinet = (await getTranslations('studio'))('title');
  return {
    title: playlist ? `${pickText(playlist.title, ctx.locale, ctx.main)} · ${cabinet}` : fallback,
    robots: { index: false },
  };
}

/** Плейлист или аудиосерия в кабинете: идёт ли цикл и материалы (PDF, Word). */
export default async function StudioPlaylistPage({ params }: Props) {
  const user = await studioUser();
  const t = await getTranslations('studio');
  const tp = await getTranslations('studio.playlists');
  const tm = await getTranslations('studio.materials');
  if (!user) {
    return (
      <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
    );
  }
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const [ctx, site, [playlist], details, files] = await Promise.all([
    getTextContext(),
    getSite(),
    studio().playlists({ id: id.data }),
    playlistEditor().details(id.data),
    attachments().forStudio({ collectionId: id.data }),
  ]);
  if (!playlist || !details) notFound();
  const canPublish = isAllowed(user, 'content.publish');
  const title = pickText(playlist.title, ctx.locale, ctx.main);
  // ссылка «на сайте» — только если слушатель действительно увидит плейлист
  const onSite = await library().collection(playlist.slug);
  const visible = onSite !== null;
  // открытый плейлист меняет только преподаватель (проверяет и сервер)
  const canEdit = canPublish || playlist.status !== 'published';
  const date = new Intl.DateTimeFormat('ru', {
    dateStyle: 'long',
    timeZone: site['site.time_zone'],
  });

  return (
    <div className="flex flex-col gap-5">
      <Back href="/studio/playlists">{tp('back')}</Back>
      <h1 className="font-serif text-2xl leading-tight font-bold wrap-anywhere">
        <bdi>{title}</bdi>
      </h1>
      <p className="text-ink-2">
        {tp(`kind.${playlist.kind}`)} ·{' '}
        <Link
          href={`/studio/materials?collection=${playlist.id}`}
          className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
        >
          {tp('lessons', { count: playlist.lessons })}
        </Link>{' '}
        ·{' '}
        {playlist.status === 'published' && !visible
          ? tp('emptyHidden')
          : t(`status.${playlist.status}`)}
      </p>
      {visible ? (
        <Link
          href={`/p/${playlist.slug}`}
          className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
        >
          {tp('openPublic')}
        </Link>
      ) : null}
      <p className="font-semibold">
        {playlist.finishedAt
          ? tp('finishedOn', { date: date.format(playlist.finishedAt) })
          : tp('ongoing')}
      </p>
      <CycleToggle id={playlist.id} title={title} finished={playlist.finishedAt !== null} />

      {playlist.status !== 'published' && canPublish ? (
        <ShowPlaylist id={playlist.id} title={title} />
      ) : null}

      {/* уроков бывает двести: остальное на странице стоит под ними, в семи экранах ниже */}
      <nav aria-label={tp('jump')} className="flex flex-wrap gap-2">
        {[
          ['playlist-edit', tp('editHeading')],
          ...(canEdit && storage() ? [['playlist-cover', tp('coverHeading')]] : []),
          ['playlist-materials', tm('heading')],
          ...(isAllowed(user, 'poll.create') || isAllowed(user, 'quiz.create')
            ? [['playlist-activities', (await getTranslations('cabinet.activities'))('title')]]
            : []),
        ].map(([target, label]) => (
          <a
            key={target}
            href={`#${target}`}
            className="flex min-h-11 items-center gap-1 rounded-full border border-line bg-surface px-4 text-sm font-semibold"
          >
            {label}
            <Icon name="down" width={16} height={16} className="shrink-0 text-ink-2" />
          </a>
        ))}
      </nav>

      <section aria-labelledby="playlist-lessons" className="flex flex-col gap-4">
        <h2 id="playlist-lessons" className="font-serif text-xl font-bold">
          {tp('lessonsHeading')}
        </h2>
        <PlaylistItems
          id={playlist.id}
          items={details.items.map((i) => ({
            id: i.id,
            title: pickText(i.title, ctx.locale, ctx.main),
            status: t(`status.${i.status}`),
            hidden: i.status !== 'published',
          }))}
        />
        <AddToPlaylist id={playlist.id} />
      </section>

      <section aria-labelledby="playlist-edit" className="flex flex-col gap-3">
        <h2 id="playlist-edit" className="font-serif text-xl font-bold">
          {tp('editHeading')}
        </h2>
        {canEdit ? (
          <LessonEditForm
            of="playlist"
            id={playlist.id}
            title={playlist.title[ctx.main] ?? ''}
            description={details.description?.[ctx.main] ?? ''}
            live={visible}
          />
        ) : (
          <p className="text-ink-2">{tp('teacherOnly')}</p>
        )}
      </section>

      {canEdit && storage() ? (
        <section aria-labelledby="playlist-cover" className="flex flex-col gap-3">
          <h2 id="playlist-cover" className="font-serif text-xl font-bold">
            {tp('coverHeading')}
          </h2>
          <CoverForm
            id={playlist.id}
            current={
              details.coverAssetId
                ? `/media/cover/${details.coverAssetId}`
                : (onSite?.cover ?? null)
            }
            own={details.coverAssetId !== null}
          />
        </section>
      ) : null}

      <section aria-labelledby="playlist-materials" className="flex flex-col gap-3">
        <h2 id="playlist-materials" className="font-serif text-xl font-bold">
          {tm('heading')}
        </h2>
        <p className="text-ink-2">{tm('introPlaylist')}</p>
        {canPublish ? null : <p className="text-sm text-ink-2">{tm('helperNote')}</p>}
        <AttachmentsEditor
          owner={{ collectionId: playlist.id }}
          items={editorAttachments(files, user, ctx)}
          canPublish={canPublish}
          max={MAX_ATTACHMENTS}
          live={visible}
        />
      </section>

      <ActivitiesPart user={user} place={{ kind: 'playlist', id: playlist.id }} as="section" />

      {isAllowed(user, 'content.trash') ? <TrashButton kind="playlist" id={playlist.id} /> : null}
    </div>
  );
}
