import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createStudio, type Studio } from './studio';
import { refKey, type VideoRef } from './video-links';
import type { MetaResult, Resolved } from './video-meta';

let db: Database;
let stop: () => Promise<void>;
let studio: Studio;
let series: string;
let teacher: string;
let editor: string;

async function user(role: 'teacher' | 'editor') {
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  return u!.id;
}
async function asset(owner: string, status: 'uploading' | 'uploaded' | 'ready' = 'uploaded') {
  const id = crypto.randomUUID();
  await db.insert(schema.mediaAssets).values({
    id,
    kind: 'audio',
    storageKey: `uploads/${id}`,
    mime: 'audio/mpeg',
    sizeBytes: 10,
    status,
    createdBy: owner,
    ...(status === 'ready' ? { playbackKey: `media/${id}/listen.m4a`, durationSec: 125 } : {}),
  });
  return id;
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  studio = createStudio(db);
  teacher = await user('teacher');
  editor = await user('editor');
  const [section] = await db
    .insert(schema.sections)
    .values({
      key: 'audio',
      kind: 'audio',
      navKey: 'lectures',
      label: { ru: 'Аудио' },
      position: 4,
    })
    .returning({ id: schema.sections.id });
  const [col] = await db
    .insert(schema.collections)
    .values({
      kind: 'audio_series',
      slug: 'seriya',
      title: { ru: 'Серия' },
      sectionId: section!.id,
      status: 'published',
    })
    .returning({ id: schema.collections.id });
  series = col!.id;
});
afterAll(async () => stop?.());

describe('новый аудиоурок', () => {
  it('черновик в разделе «Аудио», в конце выбранной серии', async () => {
    const a = await asset(editor);
    const r1 = await studio.createAudioLesson(editor, {
      title: 'Первый урок',
      collectionId: series,
      assetId: a,
    });
    const r2 = await studio.createAudioLesson(editor, {
      title: 'Второй урок',
      collectionId: series,
      assetId: await asset(editor),
    });
    expect(r1.ok && r2.ok).toBe(true);
    const item = await studio.item((r1 as { id: string }).id);
    expect(item).toMatchObject({
      status: 'draft',
      format: 'audio',
      source: 'upload',
      title: { ru: 'Первый урок' },
      media: { status: 'uploaded' },
    });
    expect(item!.slug).toMatch(/^pervyy-urok-[0-9a-z]{6}$/);
    const order = await db
      .select({ id: schema.collectionItems.contentItemId, p: schema.collectionItems.position })
      .from(schema.collectionItems)
      .where(eq(schema.collectionItems.collectionId, series));
    expect(order.sort((x, y) => x.p - y.p).map((o) => o.id)).toEqual([
      (r1 as { id: string }).id,
      (r2 as { id: string }).id,
    ]);
  });

  it('название сохраняется на основном языке сайта', async () => {
    await db
      .insert(schema.siteSettings)
      .values({ key: 'site.locales', value: { enabled: ['ce', 'ru'], default: 'ce' } });
    try {
      const r = await studio.createAudioLesson(editor, {
        title: 'Iилма',
        collectionId: null,
        assetId: await asset(editor),
      });
      if (!r.ok) throw new Error(r.error);
      expect((await studio.item(r.id))?.title).toEqual({ ce: 'Iилма' });
    } finally {
      await db.delete(schema.siteSettings).where(eq(schema.siteSettings.key, 'site.locales'));
    }
  });

  it('чужой, недогруженный или уже занятый файл не подходит', async () => {
    const other = await asset(teacher);
    expect(
      await studio.createAudioLesson(editor, { title: 'X', collectionId: null, assetId: other }),
    ).toEqual({
      ok: false,
      error: 'media_not_found',
    });
    const partial = await asset(editor, 'uploading');
    expect(
      await studio.createAudioLesson(editor, { title: 'X', collectionId: null, assetId: partial }),
    ).toEqual({
      ok: false,
      error: 'media_not_found',
    });
    const used = await asset(editor);
    const first = await studio.createAudioLesson(editor, {
      title: 'X',
      collectionId: null,
      assetId: used,
    });
    if (!first.ok) throw new Error(first.error);
    // ответ потерялся, человек нажал ещё раз: тот же урок, второго нет
    expect(
      await studio.createAudioLesson(editor, { title: 'Y', collectionId: null, assetId: used }),
    ).toEqual({ ok: true, id: first.id, seen: expect.any(String) });
    expect((await studio.item(first.id))?.title).toEqual({ ru: 'Y' });
    // опубликованный или удалённый урок так не переписать
    await db
      .update(schema.contentItems)
      .set({ deletedAt: new Date() })
      .where(eq(schema.contentItems.id, first.id));
    expect(
      await studio.createAudioLesson(editor, { title: 'Z', collectionId: null, assetId: used }),
    ).toEqual({
      ok: false,
      error: 'media_in_use',
    });
  });

  it('«Обработать ещё раз»: только после сбоя обработки, файл встаёт в очередь заново', async () => {
    const a = await asset(editor);
    const r = await studio.createAudioLesson(editor, {
      title: 'Сбой',
      collectionId: null,
      assetId: a,
    });
    if (!r.ok) throw new Error(r.error);
    const set = (patch: Partial<typeof schema.mediaAssets.$inferInsert>) =>
      db.update(schema.mediaAssets).set(patch).where(eq(schema.mediaAssets.id, a));
    await set({ status: 'failed', processingError: 'not_audio', attempts: 1 });
    expect(await studio.retryAudio(editor, r.id)).toEqual({ ok: false, error: 'nothing_to_retry' });
    await set({ processingError: 'worker_crashed', attempts: 3 });
    expect(await studio.retryAudio(editor, r.id)).toEqual({ ok: true });
    const [row] = await db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, a));
    expect(row).toMatchObject({ status: 'uploaded', attempts: 0, processingError: null });
    expect(await studio.retryAudio(editor, r.id)).toEqual({ ok: false, error: 'nothing_to_retry' });
    expect(await studio.retryAudio(editor, crypto.randomUUID())).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('пустое название и несуществующая серия отклоняются', async () => {
    const a = await asset(editor);
    expect(
      await studio.createAudioLesson(editor, { title: '   ', collectionId: null, assetId: a }),
    ).toEqual({
      ok: false,
      error: 'title_required',
    });
    expect(
      await studio.createAudioLesson(editor, {
        title: 'Z',
        collectionId: crypto.randomUUID(),
        assetId: a,
      }),
    ).toEqual({ ok: false, error: 'collection_not_found' });
    // плейлист видео — не аудиосерия
    const [videos] = await db
      .insert(schema.sections)
      .values({
        key: 'videos',
        kind: 'videos',
        navKey: 'lectures',
        label: { ru: 'Видео' },
        position: 1,
      })
      .returning({ id: schema.sections.id });
    const [playlist] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'pl', title: { ru: 'Плейлист' }, sectionId: videos!.id })
      .returning({ id: schema.collections.id });
    expect(
      await studio.createAudioLesson(editor, {
        title: 'Z',
        collectionId: playlist!.id,
        assetId: a,
      }),
    ).toEqual({ ok: false, error: 'collection_not_found' });
  });
});

describe('публикация', () => {
  it('до конца обработки опубликовать нельзя; после — может только преподаватель', async () => {
    const a = await asset(editor);
    const r = await studio.createAudioLesson(editor, {
      title: 'Урок',
      collectionId: null,
      assetId: a,
    });
    const id = (r as { id: string }).id;
    expect(await studio.publish(teacher, id)).toEqual({ ok: false, error: 'media_not_ready' });

    await db
      .update(schema.mediaAssets)
      .set({ status: 'ready', playbackKey: 'media/x/listen.m4a' })
      .where(eq(schema.mediaAssets.id, a));
    // editor не преподаватель: БД не даст подставить его как проверившего
    await expect(studio.publish(editor, id)).rejects.toThrow();
    expect(await studio.publish(teacher, id)).toEqual({ ok: true });
    expect(await studio.item(id)).toMatchObject({ status: 'published' });
    const log = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
    expect(log.map((l) => l.action)).toContain('content.publish');
  });

  it('публикуется только то, что преподаватель видел (ADR 0025)', async () => {
    const r = await studio.createAudioLesson(editor, {
      title: 'Бадр',
      collectionId: null,
      assetId: await asset(editor, 'ready'),
    });
    const id = (r as { id: string }).id;
    const seen = async () => (await studio.item(id))!.seen;
    const changed = { ok: false, error: 'changed' };

    const first = await seen();
    await db
      .update(schema.contentItems)
      .set({ title: { ru: 'Бадр: новое имя' } })
      .where(eq(schema.contentItems.id, id));
    expect(await studio.publish(teacher, id, first)).toEqual(changed);

    const second = await seen();
    await db
      .update(schema.contentItems)
      .set({ mediaAssetId: await asset(editor, 'ready') })
      .where(eq(schema.contentItems.id, id));
    expect(await studio.publish(teacher, id, second)).toEqual(changed);
    expect(await studio.item(id)).toMatchObject({ status: 'draft' });

    // служебное поле версию не меняет; у списка и карточки она одна
    const third = await seen();
    await db
      .update(schema.contentItems)
      .set({ durationSec: 77 })
      .where(eq(schema.contentItems.id, id));
    expect((await studio.readyDrafts()).find((l) => l.id === id)?.seen).toBe(third);
    expect(await studio.publish(teacher, id, third)).toEqual({ ok: true });
  });

  it('урок без своего файла и не из YouTube опубликовать нельзя', async () => {
    const [row] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'audio',
        slug: 'no-file',
        title: { ru: 'Файл пропал' },
        source: 'upload',
      })
      .returning({ id: schema.contentItems.id });
    expect(await studio.publish(teacher, row!.id)).toEqual({
      ok: false,
      error: 'media_not_ready',
    });
  });

  it('скрытая серия не открывается сама, когда в ней публикуют урок', async () => {
    const [audio] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.kind, 'audio'));
    const [hidden] = await db
      .insert(schema.collections)
      .values({
        kind: 'audio_series',
        slug: 'hidden',
        title: { ru: 'Скрытая' },
        sectionId: audio!.id,
        status: 'draft',
      })
      .returning({ id: schema.collections.id });
    const a = await asset(editor, 'ready');
    const r = await studio.createAudioLesson(editor, {
      title: 'Урок скрытой серии',
      collectionId: hidden!.id,
      assetId: a,
    });
    expect(await studio.publish(teacher, (r as { id: string }).id)).toEqual({ ok: true });
    const [col] = await db
      .select({ status: schema.collections.status })
      .from(schema.collections)
      .where(eq(schema.collections.id, hidden!.id));
    expect(col!.status).toBe('draft');
  });

  it('список кабинета показывает свои загрузки и состояние обработки', async () => {
    const list = await studio.list();
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]).toHaveProperty('mediaStatus');
  });
});

describe('уроки из YouTube в кабинете', () => {
  const released = new Date('2025-03-01T10:00:00Z');
  async function video(
    slug: string,
    status: 'draft' | 'published' | 'archived',
    place: { collectionId: string; position: number } | null,
  ) {
    const [row] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug,
        title: { ru: slug },
        status,
        publishedAt: released,
        ...(status === 'published' ? { verifiedBy: teacher, verifiedAt: released } : {}),
        source: 'youtube',
        externalId: `v-${slug}`,
      })
      .returning({ id: schema.contentItems.id });
    if (place) {
      await db.insert(schema.collectionItems).values({
        collectionId: place.collectionId,
        contentItemId: row!.id,
        position: place.position,
      });
    }
    return row!.id;
  }

  it('в списке есть уроки без своего файла; черновики плейлиста — по порядку в плейлисте', async () => {
    const [col] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'yt-pl', title: { ru: 'Плейлист' }, status: 'published' })
      .returning({ id: schema.collections.id });
    const collectionId = col!.id;
    const second = await video('yt-2', 'draft', { collectionId, position: 2 });
    const first = await video('yt-1', 'draft', { collectionId, position: 1 });
    const published = await video('yt-3', 'published', { collectionId, position: 3 });
    const archived = await video('yt-4', 'archived', { collectionId, position: 4 });
    const elsewhere = await video('yt-5', 'draft', null);

    const all = await studio.list();
    expect(all.map((x) => x.id)).toEqual(
      expect.arrayContaining([first, second, published, archived, elsewhere]),
    );
    expect(all.find((x) => x.id === first)).toMatchObject({
      status: 'draft',
      source: 'youtube',
      mediaStatus: null,
    });

    const drafts = await studio.list({ status: 'draft', collectionId });
    expect(drafts.map((x) => x.id)).toEqual([first, second]);
    // главный список кабинета — свои файлы: импорт из YouTube их не вытесняет
    const own = await studio.list({ source: 'upload' });
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((x) => x.source === 'upload')).toBe(true);
    // плейлисты, где ждут публикации черновики из YouTube (архив и уроки вне плейлиста — нет)
    expect(await studio.draftCollections()).toEqual([
      { id: collectionId, title: { ru: 'Плейлист' }, drafts: 2 },
    ]);
    expect(await studio.collection(collectionId)).toEqual({
      id: collectionId,
      title: { ru: 'Плейлист' },
    });
    expect(await studio.collection(crypto.randomUUID())).toBeNull();
  });

  it('число уроков — по тому же фильтру, что и список; плейлисты урока — и черновики', async () => {
    const lists = await db
      .insert(schema.collections)
      .values([
        { kind: 'playlist', slug: 'cnt-a', title: { ru: 'А' }, status: 'published', position: 900 },
        { kind: 'playlist', slug: 'cnt-b', title: { ru: 'Б' }, status: 'draft', position: 901 },
        {
          kind: 'playlist',
          slug: 'cnt-gone',
          title: { ru: 'Удалён' },
          position: 902,
          deletedAt: new Date(),
        },
      ])
      .returning({ id: schema.collections.id });
    const [a, b, gone] = lists.map((l) => l.id);
    const one = await video('cnt-1', 'draft', { collectionId: a!, position: 0 });
    await video('cnt-2', 'published', { collectionId: a!, position: 1 });
    const alone = await video('cnt-3', 'draft', null);
    await db.insert(schema.collectionItems).values([
      { collectionId: b!, contentItemId: one, position: 0 },
      { collectionId: gone!, contentItemId: one, position: 0 },
    ]);
    for (const filter of [
      {},
      { status: 'draft' as const },
      { collectionId: a! },
      { collectionId: a!, status: 'draft' as const },
      { query: 'cnt' },
      { outside: true },
      { failed: true },
      { query: 'cnt', notIn: a! },
    ]) {
      expect(await studio.countLessons(filter), JSON.stringify(filter)).toBe(
        (await studio.list(filter, 1000)).length,
      );
    }
    expect(await studio.countLessons({ collectionId: a! })).toBe(2);
    const where = await studio.playlistsOf([one, alone]);
    expect(where.get(one)).toEqual([
      { id: a, title: { ru: 'А' } },
      { id: b, title: { ru: 'Б' } },
    ]);
    expect(where.has(alone)).toBe(false);
  });

  it('черновики импорта по ссылкам (VK, Rutube) и черновики вне плейлистов', async () => {
    const [col] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'rt-pl', title: { ru: 'Книга' }, status: 'published' })
      .returning({ id: schema.collections.id });
    const [inPlaylist, outside] = await db
      .insert(schema.contentItems)
      .values([
        {
          type: 'lesson',
          format: 'video',
          slug: 'rt-1',
          title: { ru: 'Rutube в плейлисте' },
          source: 'rutube',
          externalId: '5'.repeat(32),
        },
        {
          type: 'short',
          format: 'video',
          slug: 'vk-1',
          title: { ru: 'VK вне плейлиста' },
          source: 'vk',
          externalId: '-1_2',
        },
      ])
      .returning({ id: schema.contentItems.id });
    await db
      .insert(schema.collectionItems)
      .values({ collectionId: col!.id, contentItemId: inPlaylist!.id, position: 0 });

    expect(await studio.draftCollections()).toContainEqual({
      id: col!.id,
      title: { ru: 'Книга' },
      drafts: 1,
    });
    const loose = await studio.list({ status: 'draft', outside: true });
    const ids = loose.map((x) => x.id);
    expect(ids).toContain(outside!.id);
    expect(ids).not.toContain(inPlaylist!.id);
    // свои загрузки (аудио) — не импорт
    expect(loose.every((x) => x.source !== 'upload')).toBe(true);
    expect(await studio.outsideDrafts()).toBe(loose.length);
  });

  it('черновик из YouTube публикует только преподаватель; дата выхода ролика сохраняется', async () => {
    const id = await video('yt-6', 'draft', null);
    expect(await studio.item(id)).toMatchObject({
      status: 'draft',
      source: 'youtube',
      externalId: 'v-yt-6',
      media: null,
    });
    // editor не преподаватель: БД не даст подставить его как проверившего
    await expect(studio.publish(editor, id)).rejects.toThrow();
    expect(await studio.publish(teacher, id)).toEqual({ ok: true });
    const [row] = await db
      .select({ status: schema.contentItems.status, at: schema.contentItems.publishedAt })
      .from(schema.contentItems)
      .where(eq(schema.contentItems.id, id));
    expect(row).toEqual({ status: 'published', at: released });
  });
});

describe('плейлисты в кабинете', () => {
  it('обложка плейлиста — картинка его первого урока', async () => {
    const [pl] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'oblozhka', title: { ru: 'С обложкой' } })
      .returning({ id: schema.collections.id });
    const lessons = await db
      .insert(schema.contentItems)
      .values(
        ['coverVideo1', 'coverVideo2'].map((externalId) => ({
          type: 'lesson' as const,
          format: 'video' as const,
          source: 'youtube' as const,
          externalId,
          slug: externalId.toLowerCase(),
          title: { ru: externalId },
        })),
      )
      .returning({ id: schema.contentItems.id });
    await db.insert(schema.collectionItems).values(
      lessons.map((l, i) => ({
        collectionId: pl!.id,
        contentItemId: l.id,
        position: 2 - i,
      })),
    );
    const [card] = await studio.playlists({ id: pl!.id });
    expect(card?.cover).toBe('/media/yt/coverVideo2');
  });

  it('цикл отмечается завершённым и снова идущим, с записью в журнал действий', async () => {
    const [pl] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: 'cikl', title: { ru: 'Цикл' }, status: 'published' })
      .returning({ id: schema.collections.id });
    const id = pl!.id;
    const list = await studio.playlists();
    expect(list.find((p) => p.id === id)).toEqual({
      id,
      kind: 'playlist',
      slug: 'cikl',
      title: { ru: 'Цикл' },
      sectionId: null,
      section: null,
      status: 'published',
      lessons: 0,
      live: 0,
      finishedAt: null,
      cover: null,
    });
    expect(list.find((p) => p.id === series)).toMatchObject({
      kind: 'audio_series',
      section: { ru: 'Аудио' },
    });

    expect(await studio.setFinished(editor, id, true)).toEqual({ ok: true });
    const finished = (await studio.playlists()).find((p) => p.id === id);
    expect(finished?.finishedAt).toBeInstanceOf(Date);
    // ещё раз «завершён» — без изменений: та же дата и без новой записи
    expect(await studio.setFinished(editor, id, true)).toEqual({ ok: true });
    expect((await studio.playlists()).find((p) => p.id === id)?.finishedAt).toEqual(
      finished!.finishedAt,
    );
    expect(await studio.setFinished(teacher, id, false)).toEqual({ ok: true });
    expect((await studio.playlists()).find((p) => p.id === id)?.finishedAt).toBeNull();
    const actions = await db
      .select({ action: schema.auditLog.action, actor: schema.auditLog.actorId })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, id))
      .orderBy(schema.auditLog.at);
    expect(actions).toEqual([
      { action: 'collection.finish', actor: editor },
      { action: 'collection.reopen', actor: teacher },
    ]);
  });

  it('удалённый, чужого вида или несуществующий плейлист — не найден', async () => {
    const [gone, course] = await db
      .insert(schema.collections)
      .values([
        { kind: 'playlist', slug: 'cikl-gone', title: { ru: 'Удалён' }, deletedAt: new Date() },
        { kind: 'course', slug: 'kurs', title: { ru: 'Курс' } },
      ])
      .returning({ id: schema.collections.id });
    for (const id of [gone!.id, course!.id, crypto.randomUUID()]) {
      expect(await studio.setFinished(editor, id, true)).toEqual({ ok: false, error: 'not_found' });
    }
    const ids = (await studio.playlists()).map((p) => p.id);
    expect(ids).not.toContain(gone!.id);
    expect(ids).not.toContain(course!.id);
    // страница одного плейлиста: удалённый и курс не открываются
    for (const id of [gone!.id, course!.id]) expect(await studio.playlists({ id })).toEqual([]);
    expect((await studio.playlists({ id: series })).map((p) => p.id)).toEqual([series]);
  });
});

describe('правка урока', () => {
  const released = new Date('2025-03-01T10:00:00Z');
  const RT = (c: string) => c.repeat(32);
  /** Площадки «в памяти»: ключ ролика → ответ. */
  const remote = new Map<string, MetaResult>();
  const okMeta: MetaResult = {
    ok: true,
    meta: {
      title: 'Ролик',
      description: '',
      durationSec: 60,
      publishedAt: null,
      thumbnailUrl: null,
      partial: false,
      blockedInRu: false,
    },
  };
  async function resolve(refs: readonly VideoRef[]): Promise<Resolved> {
    return {
      results: new Map(
        refs.map((r) => [refKey(r), remote.get(refKey(r)) ?? { ok: false, error: 'not_found' }]),
      ),
      youtube: null,
    };
  }
  let editing: Studio;
  const asEditor = () => ({ userId: editor, canPublish: false });
  const asTeacher = () => ({ userId: teacher, canPublish: true });

  async function lesson(
    over: Partial<typeof schema.contentItems.$inferInsert> = {},
  ): Promise<string> {
    const slug = `edit-${crypto.randomUUID().slice(0, 8)}`;
    const [row] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'video',
        slug,
        title: { ru: 'Старое название', ce: 'Шира цӀе' },
        description: { ru: 'Старое описание' },
        source: 'youtube',
        externalId: crypto.randomUUID().replace(/-/g, '').slice(0, 11),
        ...over,
      })
      .returning({ id: schema.contentItems.id });
    return row!.id;
  }
  async function row(id: string) {
    const [r] = await db.select().from(schema.contentItems).where(eq(schema.contentItems.id, id));
    return r!;
  }
  const published = {
    status: 'published' as const,
    publishedAt: released,
    verifiedBy: '',
    verifiedAt: released,
  };

  beforeAll(() => {
    editing = createStudio(db, { resolve });
    published.verifiedBy = teacher;
  });

  it('черновик правит помощник: главный язык меняется, другие языки остаются', async () => {
    const id = await lesson();
    expect(
      await editing.update(asEditor(), id, { title: '  Новое название  ', description: '  ' }),
    ).toEqual({ ok: true });
    expect(await row(id)).toMatchObject({
      title: { ru: 'Новое название', ce: 'Шира цӀе' },
      description: null,
      status: 'draft',
      verifiedBy: null,
    });
    const log = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'content.edit', actorId: editor });
  });

  it('опубликованный урок правит только преподаватель, и правка подтверждается заново', async () => {
    const id = await lesson(published);
    expect(await editing.update(asEditor(), id, { title: 'Правка помощника' })).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect((await row(id)).title).toEqual({ ru: 'Старое название', ce: 'Шира цӀе' });

    expect(await editing.update(asTeacher(), id, { description: 'Новое описание' })).toEqual({
      ok: true,
    });
    const after = await row(id);
    expect(after.description).toEqual({ ru: 'Новое описание' });
    expect(after.status).toBe('published');
    expect(after.verifiedBy).toBe(teacher);
    expect(after.verifiedAt!.getTime()).toBeGreaterThan(released.getTime());
    // дата публикации у слушателей не меняется
    expect(after.publishedAt).toEqual(released);
  });

  it('пустое название, удалённый и несуществующий урок', async () => {
    const id = await lesson();
    expect(await editing.update(asEditor(), id, { title: '   ' })).toEqual({
      ok: false,
      error: 'title_required',
    });
    const gone = await lesson({ deletedAt: released });
    for (const missing of [gone, crypto.randomUUID()]) {
      expect(await editing.update(asTeacher(), missing, { title: 'X' })).toEqual({
        ok: false,
        error: 'not_found',
      });
    }
  });

  it('плеер Rutube или VK к уроку YouTube — только существующий ролик', async () => {
    const id = await lesson();
    remote.set(`rutube:${RT('a')}`, okMeta);
    expect(
      await editing.update(asEditor(), id, { player: `https://rutube.ru/video/${RT('a')}/` }),
    ).toEqual({ ok: true });
    expect((await row(id)).embedUrl).toBe(`https://rutube.ru/play/embed/${RT('a')}/`);
    // тот же плеер ещё раз — не «занят»
    expect(
      await editing.update(asEditor(), id, { player: `https://rutube.ru/play/embed/${RT('a')}` }),
    ).toEqual({ ok: true });

    remote.set('vk:-7_8', { ok: false, error: 'no_embed' });
    const cases: Array<[string, string]> = [
      [`https://youtu.be/dQw4w9WgXcQ`, 'platform'],
      ['не ссылка', 'not_link'],
      ['https://dzen.ru/video/watch/1', 'unsupported_site'],
      [`https://rutube.ru/video/${RT('b')}/`, 'not_found'],
      ['https://vk.com/video-7_8', 'no_embed'],
    ];
    for (const [player, reason] of cases) {
      expect(await editing.update(asEditor(), id, { player }), player).toEqual({
        ok: false,
        error: 'bad_player',
        reason,
      });
    }
    expect((await row(id)).embedUrl).toBe(`https://rutube.ru/play/embed/${RT('a')}/`);

    expect(await editing.update(asEditor(), id, { player: null })).toEqual({ ok: true });
    expect((await row(id)).embedUrl).toBeNull();
  });

  it('ролик уже плеер другого урока или отдельный урок — занят', async () => {
    remote.set(`rutube:${RT('c')}`, okMeta);
    remote.set(`rutube:${RT('d')}`, okMeta);
    const owner = await lesson({ embedUrl: `https://rutube.ru/play/embed/${RT('c')}/` });
    const own = await lesson({
      source: 'rutube',
      externalId: RT('d'),
      embedUrl: `https://rutube.ru/play/embed/${RT('d')}/`,
      title: { ru: 'Урок с Rutube' },
    });
    const id = await lesson();
    expect(
      await editing.update(asEditor(), id, { player: `https://rutube.ru/video/${RT('c')}/` }),
    ).toEqual({
      ok: false,
      error: 'player_in_use',
      lesson: { id: owner, title: { ru: 'Старое название', ce: 'Шира цӀе' } },
    });
    expect(
      await editing.update(asEditor(), id, { player: `https://rutube.ru/video/${RT('d')}/` }),
    ).toEqual({
      ok: false,
      error: 'player_in_use',
      lesson: { id: own, title: { ru: 'Урок с Rutube' } },
    });
  });

  it('удалённый урок ролик не занимает; плеер другого урока находится и рядом с удалённым', async () => {
    remote.set(`rutube:${RT('8')}`, okMeta);
    // ролик был отдельным уроком, урок удалили
    await lesson({
      source: 'rutube',
      externalId: RT('8'),
      embedUrl: `https://rutube.ru/play/embed/${RT('8')}/`,
      deletedAt: released,
    });
    const id = await lesson();
    expect(
      await editing.update(asEditor(), id, { player: `https://rutube.ru/video/${RT('8')}/` }),
    ).toEqual({ ok: true });
    // теперь это плеер урока id: третьему уроку он занят
    const third = await lesson();
    expect(
      await editing.update(asEditor(), third, { player: `https://rutube.ru/video/${RT('8')}/` }),
    ).toMatchObject({ ok: false, error: 'player_in_use', lesson: { id } });
  });

  it('к аудиоуроку можно добавить видео VK или Rutube и убрать его', async () => {
    remote.set(`rutube:${RT('0')}`, okMeta);
    const player = `https://rutube.ru/video/${RT('0')}/`;
    const id = await lesson({ format: 'audio', source: 'upload', externalId: null });
    expect(await editing.update(asEditor(), id, { player })).toEqual({ ok: true });
    expect(await row(id)).toMatchObject({
      format: 'audio',
      embedUrl: `https://rutube.ru/play/embed/${RT('0')}/`,
    });
    // видео одной лекции не ставится второму уроку
    const other = await lesson({ format: 'audio', source: 'upload', externalId: null });
    expect(await editing.update(asEditor(), other, { player })).toMatchObject({
      ok: false,
      error: 'player_in_use',
      lesson: { id },
    });
    expect(await editing.update(asEditor(), id, { player: null })).toEqual({ ok: true });
    expect((await row(id)).embedUrl).toBeNull();
  });

  it('у опубликованного аудиоурока видео меняет преподаватель, и последнее содержимое не убрать', async () => {
    const id = await lesson({
      ...published,
      verifiedBy: teacher,
      format: 'audio',
      source: 'upload',
      externalId: null,
      embedUrl: `https://rutube.ru/play/embed/${RT('4')}/`,
    });
    expect(await editing.update(asEditor(), id, { player: null })).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await editing.update(asTeacher(), id, { player: null })).toEqual({
      ok: false,
      error: 'nothing_to_play',
    });
  });

  it('у урока из ролика Rutube плеер не меняется; у опубликованного — преподавателем', async () => {
    remote.set(`rutube:${RT('e')}`, okMeta);
    const player = `https://rutube.ru/video/${RT('e')}/`;
    const rutube = await lesson({
      source: 'rutube',
      externalId: RT('f'),
      embedUrl: `https://rutube.ru/play/embed/${RT('f')}/`,
    });
    for (const id of [rutube]) {
      expect(await editing.update(asTeacher(), id, { player })).toEqual({
        ok: false,
        error: 'player_not_allowed',
      });
    }
    // название у таких уроков править можно
    expect(await editing.update(asTeacher(), rutube, { title: 'Урок с Rutube' })).toEqual({
      ok: true,
    });

    const live = await lesson(published);
    expect(await editing.update(asEditor(), live, { player })).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await editing.update(asTeacher(), live, { player })).toEqual({ ok: true });
    expect((await row(live)).embedUrl).toBe(`https://rutube.ru/play/embed/${RT('e')}/`);
  });

  it('урок с плеером VK или Rutube публикуется без своего файла', async () => {
    const rutube = await lesson({
      source: 'rutube',
      externalId: RT('9'),
      embedUrl: `https://rutube.ru/play/embed/${RT('9')}/`,
    });
    expect(await editing.publish(teacher, rutube)).toEqual({ ok: true });
    // VK без адреса плеера показать нечем
    const vk = await lesson({ source: 'vk', externalId: '-1_99' });
    expect(await editing.publish(teacher, vk)).toEqual({ ok: false, error: 'media_not_ready' });
  });

  describe('аудио в Telegram (ссылка на пост)', () => {
    const tg = (post: number) => `https://t.me/lectures_channel/${post}`;
    const audits = (id: string) =>
      db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));

    it('ссылка приводится к одному виду; правка видна в журнале действий', async () => {
      const id = await lesson();
      expect(
        await editing.update(asEditor(), id, { audioLink: ' t.me/Lectures_Channel/70?single ' }),
      ).toEqual({ ok: true });
      expect(await row(id)).toMatchObject({ audioLink: tg(70), status: 'draft', verifiedBy: null });
      const log = await audits(id);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({
        action: 'content.edit',
        actorId: editor,
        before: expect.objectContaining({ audioLink: null }),
        after: expect.objectContaining({ fields: ['audio'], audioLink: tg(70) }),
      });
      // та же ссылка ещё раз — ничего не меняется и не пишется
      expect(await editing.update(asEditor(), id, { audioLink: tg(70) })).toEqual({ ok: true });
      expect(await audits(id)).toHaveLength(1);
    });

    it('не ссылка на пост открытого канала — отказ, урок не меняется', async () => {
      const id = await lesson({ audioLink: tg(71) });
      for (const audioLink of [
        'https://t.me/c/1612576221/70',
        'https://t.me/lectures_channel',
        'https://www.youtube.com/watch?v=abcdefghijk',
        'просто текст',
      ]) {
        expect(await editing.update(asEditor(), id, { audioLink }), audioLink).toEqual({
          ok: false,
          error: 'bad_audio_link',
        });
      }
      expect((await row(id)).audioLink).toBe(tg(71));
      expect(await audits(id)).toHaveLength(0);
    });

    it('у опубликованного урока ссылку ставит и убирает только преподаватель', async () => {
      const id = await lesson(published);
      expect(await editing.update(asEditor(), id, { audioLink: tg(72) })).toEqual({
        ok: false,
        error: 'publish_needs_teacher',
      });
      expect((await row(id)).audioLink).toBeNull();

      expect(await editing.update(asTeacher(), id, { audioLink: tg(72) })).toEqual({ ok: true });
      const after = await row(id);
      expect(after).toMatchObject({ audioLink: tg(72), status: 'published', verifiedBy: teacher });
      expect(after.verifiedAt!.getTime()).toBeGreaterThan(released.getTime());
      expect(after.publishedAt).toEqual(released);

      expect(await editing.update(asEditor(), id, { audioLink: null })).toEqual({
        ok: false,
        error: 'publish_needs_teacher',
      });
      expect(await editing.update(asTeacher(), id, { audioLink: null })).toEqual({ ok: true });
      expect((await row(id)).audioLink).toBeNull();
    });

    it('у Shorts аудио нет; у аудиоурока и урока с Rutube — есть', async () => {
      const short = await lesson({ type: 'short' });
      expect(await editing.update(asTeacher(), short, { audioLink: tg(73) })).toEqual({
        ok: false,
        error: 'audio_not_allowed',
      });
      const audio = await lesson({ format: 'audio', source: 'upload', externalId: null });
      const rutube = await lesson({
        source: 'rutube',
        externalId: RT('c'),
        embedUrl: `https://rutube.ru/play/embed/${RT('c')}/`,
      });
      for (const [i, id] of [audio, rutube].entries()) {
        expect(await editing.update(asEditor(), id, { audioLink: tg(74 + i) })).toEqual({
          ok: true,
        });
      }
    });

    it('у опубликованного урока нельзя убрать единственное, что в нём есть', async () => {
      const only = await lesson({
        ...published,
        format: 'audio',
        source: 'telegram',
        externalId: 'lectures_channel/79',
        audioLink: tg(79),
      });
      // обе вкладки остались бы пустыми — сначала скрыть урок или вставить другую ссылку
      expect(await editing.update(asTeacher(), only, { audioLink: null })).toEqual({
        ok: false,
        error: 'nothing_to_play',
      });
      expect((await row(only)).audioLink).toBe(tg(79));
      expect(await audits(only)).toHaveLength(0);
      // другую ссылку поставить можно, и название поправить тоже
      expect(await editing.update(asTeacher(), only, { audioLink: tg(80) })).toEqual({ ok: true });
      expect(await editing.update(asTeacher(), only, { title: 'Новое название' })).toEqual({
        ok: true,
      });
      // у видеоурока из YouTube ссылку убрать можно: видео остаётся
      const video = await lesson({ ...published, audioLink: tg(81) });
      expect(await editing.update(asTeacher(), video, { audioLink: null })).toEqual({ ok: true });
      // у черновика — тоже: слушатели его не видят
      const draft = await lesson({
        format: 'audio',
        source: 'telegram',
        externalId: 'lectures_channel/82',
        audioLink: tg(82),
      });
      expect(await editing.update(asEditor(), draft, { audioLink: null })).toEqual({ ok: true });
    });

    it('урок, у которого есть только аудио в Telegram, можно опубликовать', async () => {
      const withLink = await lesson({
        format: 'audio',
        source: 'telegram',
        externalId: 'lectures_channel/76',
        audioLink: tg(76),
      });
      const without = await lesson({
        format: 'audio',
        source: 'telegram',
        externalId: 'lectures_channel/77',
      });
      const ready = (await editing.readyDrafts()).map((l) => l.id);
      expect(ready).toContain(withLink);
      expect(ready).not.toContain(without);
      expect(await editing.publish(teacher, withLink)).toEqual({ ok: true });
      expect(await editing.publish(teacher, without)).toEqual({
        ok: false,
        error: 'media_not_ready',
      });
    });
  });

  it('карточка урока для формы правки', async () => {
    const id = await lesson({
      embedUrl: `https://rutube.ru/play/embed/${RT('7')}/`,
      audioLink: 'https://t.me/lectures_channel/78',
    });
    expect(await editing.item(id)).toMatchObject({
      type: 'lesson',
      description: { ru: 'Старое описание' },
      embedUrl: `https://rutube.ru/play/embed/${RT('7')}/`,
      audioLink: 'https://t.me/lectures_channel/78',
      externalUrl: null,
    });
  });

  it('две вкладки: правка одного поля не стирает чужую правку другого', async () => {
    const id = await lesson();
    const base = { title: 'Старое название', description: 'Старое описание' };
    // А и Б открыли урок одновременно; форма всегда отправляет оба поля
    expect(
      await editing.update(asEditor(), id, { ...base, description: 'Важное от А', base }),
    ).toEqual({ ok: true });
    expect(await editing.update(asTeacher(), id, { ...base, title: 'Имя от Б', base })).toEqual({
      ok: true,
    });
    const r = await row(id);
    expect(r.title.ru).toBe('Имя от Б');
    expect(r.description?.ru).toBe('Важное от А');
  });

  it('то же поле изменил другой: не затирает, а показывает, что сохранено', async () => {
    const id = await lesson();
    const base = { title: 'Старое название', description: 'Старое описание' };
    await editing.update(asEditor(), id, { ...base, description: 'От А', base });
    expect(await editing.update(asTeacher(), id, { ...base, description: 'От Б', base })).toEqual({
      ok: false,
      error: 'changed_elsewhere',
      current: { title: 'Старое название', description: 'От А' },
    });
    expect((await row(id)).description?.ru).toBe('От А');
    // «Сохранить мой текст»: человек видел чужой вариант и выбрал свой
    const seen = { title: 'Старое название', description: 'От А' };
    expect(
      await editing.update(asTeacher(), id, { ...base, description: 'От Б', base: seen }),
    ).toEqual({ ok: true });
    expect((await row(id)).description?.ru).toBe('От Б');
    // оба набрали одно и то же — спорить не о чем
    expect(await editing.update(asTeacher(), id, { ...base, description: 'От Б', base })).toEqual({
      ok: true,
    });
  });

  it('прежнее описание остаётся в журнале: его можно восстановить', async () => {
    const id = await lesson();
    await editing.update(asEditor(), id, { description: 'Новое' });
    const [log] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
    expect(log!.before).toMatchObject({ description: { ru: 'Старое описание' } });
  });
});

describe('свой плейлист', () => {
  it('преподаватель создаёт открытый, помощник — черновик', async () => {
    const a = await studio.createPlaylist(
      { userId: teacher, canPublish: true },
      { title: ' Основы веры ', kind: 'playlist' },
    );
    const b = await studio.createPlaylist(
      { userId: editor, canPublish: false },
      { title: 'Аудио', kind: 'audio_series' },
    );
    if (!a.ok || !b.ok) throw new Error('не создан');
    const list = await studio.playlists();
    expect(list.find((c) => c.id === a.id)).toMatchObject({
      title: { ru: 'Основы веры' },
      kind: 'playlist',
      status: 'published',
    });
    expect(list.find((c) => c.id === b.id)).toMatchObject({
      kind: 'audio_series',
      status: 'draft',
    });
    // в новую аудиосерию сразу можно добавить урок
    expect((await studio.audioSeries()).map((s) => s.id)).toContain(b.id);
  });

  it('плейлист помощника открывает преподаватель, и урок в нём становится виден', async () => {
    const p = await studio.createPlaylist(
      { userId: editor, canPublish: false },
      { title: 'От помощника', kind: 'audio_series' },
    );
    if (!p.ok) throw new Error('не создан');
    const lesson = await studio.createAudioLesson(editor, {
      title: 'Урок',
      collectionId: p.id,
      assetId: await asset(editor, 'ready'),
    });
    await studio.publish(teacher, (lesson as { id: string }).id);
    const status = async () => (await studio.playlists()).find((c) => c.id === p.id)!.status;
    expect(await status()).toBe('draft');
    expect(await studio.showPlaylist(teacher, p.id)).toEqual({ ok: true });
    expect(await status()).toBe('published');
    expect(await studio.showPlaylist(teacher, crypto.randomUUID())).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('повтор после обрыва связи не создаёт второй плейлист (ADR 0022)', async () => {
    const actor = { userId: teacher, canPublish: true };
    const key = crypto.randomUUID();
    const send = (title: string) => studio.createPlaylist(actor, { title, kind: 'playlist', key });
    const both = await Promise.all([send('Хадисы'), send('Хадисы')]);
    expect(both).toEqual([
      { ok: true, id: key },
      { ok: true, id: key },
    ]);
    expect(await send('Хадисы Навави')).toMatchObject({ error: 'already_saved', id: key });
    const list = await studio.playlists();
    expect(list.filter((c) => c.title.ru?.startsWith('Хадисы'))).toHaveLength(1);

    // чужой ключ и плейлист, который уже в корзине, — не «создан»
    const taken = { ok: false, error: 'key_taken' };
    expect(
      await studio.createPlaylist(
        { userId: editor, canPublish: false },
        { title: 'Хадисы', kind: 'playlist', key },
      ),
    ).toEqual(taken);
    await db
      .update(schema.collections)
      .set({ deletedAt: new Date() })
      .where(eq(schema.collections.id, key));
    expect(await send('Хадисы')).toEqual(taken);
  });

  it('длинное название не режет эмодзи пополам, невидимое — не название', async () => {
    const make = (title: string) =>
      studio.createPlaylist({ userId: teacher, canPublish: true }, { title, kind: 'playlist' });
    const r = await make('а'.repeat(299) + '📖 и хвост');
    if (!r.ok) throw new Error(r.error);
    const [row] = await db
      .select({ title: schema.collections.title })
      .from(schema.collections)
      .where(eq(schema.collections.id, r.id));
    expect(row!.title.ru).toBe('а'.repeat(299) + '📖');
    for (const title of ['\u200b', '\u200f', '\u3164', '\u2800']) {
      expect(await make(title)).toEqual({ ok: false, error: 'title_required' });
    }
  });

  it('без названия не создаётся', async () => {
    expect(
      await studio.createPlaylist(
        { userId: teacher, canPublish: true },
        { title: '  ', kind: 'playlist' },
      ),
    ).toEqual({ ok: false, error: 'title_required' });
  });
});

describe('скрыть урок', () => {
  it('скрыт, но не черновик: дата выхода остаётся, подпись снята, показать можно ещё раз', async () => {
    const r = await studio.createAudioLesson(teacher, {
      title: 'Скрываемый',
      collectionId: null,
      assetId: await asset(teacher, 'ready'),
    });
    const id = (r as { id: string }).id;
    await studio.publish(teacher, id);
    const date = async () =>
      (
        await db
          .select({ at: schema.contentItems.publishedAt })
          .from(schema.contentItems)
          .where(eq(schema.contentItems.id, id))
      )[0]!.at;
    const at = await date();
    const before = await studio.counts();
    expect(await studio.unpublish(teacher, id)).toEqual({ ok: true });
    expect((await studio.item(id))!.status).toBe('archived');
    // помощник мог поправить скрытый урок: без новой подписи БД его не покажет
    await expect(
      db
        .update(schema.contentItems)
        .set({ status: 'published' })
        .where(eq(schema.contentItems.id, id)),
    ).rejects.toThrow();
    const after = await studio.counts();
    expect(after.published).toBe(before.published - 1);
    expect(after.draft).toBe(before.draft);
    expect((await studio.list({ status: 'published' })).map((i) => i.id)).not.toContain(id);
    await studio.publish(teacher, id);
    expect(await date()).toEqual(at);
    expect(await studio.unpublish(teacher, crypto.randomUUID())).toEqual({
      ok: false,
      error: 'not_found',
    });
  });
});
