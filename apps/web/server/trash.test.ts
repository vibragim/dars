import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { can } from '@it/shared';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import { createLibrary } from './library';
import { COVER, isJpeg } from './cover-file';
import { createPlaylistEditor } from './playlist-editor';
import { createStudio } from './studio';
import { createTrash, type TrashActor } from './trash';

const { collections, collectionItems, contentItems, mediaAssets, importRules } = schema;
let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
const storage = createMemoryStorage();
let clock = new Date('2026-12-23T10:00:00Z');
const day = (n: number) => new Date(Date.UTC(2026, 11, 23 + n, 10));

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  const rows = await db
    .insert(schema.users)
    .values([{ role: 'teacher' }, { role: 'editor' }])
    .returning({ id: schema.users.id });
  teacher = rows[0]!.id;
  editor = rows[1]!.id;
});
afterAll(async () => stop?.());
beforeEach(async () => {
  await db.delete(contentItems);
  await db.delete(collections);
  await db.delete(mediaAssets);
  storage.objects.clear();
  clock = day(0);
});

const trash = () => createTrash(db, storage, () => clock);
const all = (): TrashActor => ({ userId: teacher, scope: 'all' });
const own = (): TrashActor => ({ userId: editor, scope: 'own_drafts' });

async function audio(name = 'a') {
  const [m] = await db
    .insert(mediaAssets)
    .values({
      kind: 'audio',
      status: 'ready',
      storageKey: `uploads/${name}`,
      playbackKey: `media/${name}`,
      mime: 'audio/mpeg',
      sizeBytes: 1,
      createdBy: teacher,
    })
    .returning({ id: mediaAssets.id });
  storage.objects.set(`uploads/${name}`, new Uint8Array(1));
  storage.objects.set(`media/${name}`, new Uint8Array(1));
  return m!.id;
}
async function lesson(over: Partial<typeof contentItems.$inferInsert> = {}) {
  const [i] = await db
    .insert(contentItems)
    .values({
      type: 'lesson',
      format: 'audio',
      slug: crypto.randomUUID(),
      title: { ru: 'Урок' },
      createdBy: teacher,
      ...over,
    })
    .returning({ id: contentItems.id, slug: contentItems.slug });
  return i!;
}
const live = () => ({
  status: 'published' as const,
  verifiedBy: teacher,
  verifiedAt: new Date(),
  publishedAt: new Date(),
});
async function playlist(
  over: Partial<typeof collections.$inferInsert> = {},
  lessons: string[] = [],
) {
  const [c] = await db
    .insert(collections)
    .values({
      kind: 'playlist',
      slug: crypto.randomUUID(),
      title: { ru: 'Цикл' },
      status: 'published',
      ...over,
    })
    .returning({ id: collections.id, slug: collections.slug });
  if (lessons.length > 0) {
    await db.insert(collectionItems).values(
      lessons.map((contentItemId, position) => ({
        collectionId: c!.id,
        contentItemId,
        position,
      })),
    );
  }
  return c!;
}

describe('корзина', () => {
  it('права: удаляет преподаватель, редактор — только своё', () => {
    expect(can('teacher', 'content.trash')).toBe(true);
    for (const role of ['admin', 'editor', 'moderator', 'assistant', 'listener'] as const) {
      expect(can(role, 'content.trash')).toBe(false);
    }
  });

  it('опубликованный урок пропадает с сайта и возвращается скрытым', async () => {
    const l = await lesson({ mediaAssetId: await audio(), ...live() });
    const library = createLibrary(db);
    expect(await library.lesson(l.slug)).not.toBeNull();
    expect(await trash().trashLesson(all(), l.id)).toEqual({ ok: true });
    expect(await library.lesson(l.slug)).toBeNull();
    clock = day(10);
    expect(await trash().list(all())).toMatchObject([{ kind: 'lesson', id: l.id, daysLeft: 20 }]);
    expect(await trash().restore(all(), 'lesson', l.id)).toEqual({ ok: true });
    expect(await createStudio(db).item(l.id)).toMatchObject({ status: 'archived' });
    expect(await trash().list(all())).toEqual([]);
  });

  it('редактор удаляет и возвращает только свой черновик', async () => {
    const mine = await lesson({ createdBy: editor });
    const theirs = await lesson();
    const shown = await lesson({ createdBy: editor, mediaAssetId: await audio(), ...live() });
    expect(await trash().trashLesson(own(), mine.id)).toEqual({ ok: true });
    for (const id of [theirs.id, shown.id]) {
      expect(await trash().trashLesson(own(), id)).toEqual({ ok: false, error: 'forbidden' });
    }
    await trash().trashLesson(all(), theirs.id);
    await trash().trashLesson(all(), shown.id);
    expect((await trash().list(own())).map((r) => r.id)).toEqual([mine.id]);
    expect(await trash().restore(own(), 'lesson', shown.id)).toMatchObject({ ok: false });
    expect(await trash().restore(own(), 'lesson', mine.id)).toEqual({ ok: true });
  });

  it('ролик успели поставить в другой урок — второй урок с ним не вернуть', async () => {
    const id = 'a'.repeat(32);
    const own = await lesson({
      source: 'rutube',
      format: 'video',
      externalId: id,
      externalUrl: `https://rutube.ru/video/${id}/`,
      embedUrl: `https://rutube.ru/play/embed/${id}/`,
    });
    await trash().trashLesson(all(), own.id);
    const other = await lesson({
      source: 'youtube',
      format: 'video',
      externalId: 'dQw4w9WgXcQ',
      title: { ru: 'Другой' },
      embedUrl: `https://rutube.ru/play/embed/${id}/`,
    });
    expect(await trash().restore(all(), 'lesson', own.id)).toEqual({
      ok: false,
      error: 'video_in_use',
      lesson: { id: other.id, title: { ru: 'Другой' } },
    });
    await db.update(contentItems).set({ embedUrl: null }).where(eq(contentItems.id, other.id));
    expect(await trash().restore(all(), 'lesson', own.id)).toEqual({ ok: true });
  });

  it('плейлист удаляется без уроков, а его синхронизация выключается', async () => {
    const l = await lesson({ mediaAssetId: await audio(), ...live() });
    const c = await playlist({}, [l.id]);
    await db.insert(importRules).values({
      source: 'youtube_playlist',
      externalId: 'PLtest',
      targetCollectionId: c.id,
      createdBy: teacher,
    });
    expect(await trash().trashPlaylist(teacher, c.id)).toEqual({ ok: true });
    expect(await createLibrary(db).lesson(l.slug)).not.toBeNull();
    expect((await db.select().from(importRules))[0]!.enabled).toBe(false);
    expect(await trash().restore(all(), 'playlist', c.id)).toEqual({ ok: true });
    expect((await createLibrary(db).collection(c.slug))?.items).toHaveLength(1);
  });

  it('через 30 дней исчезает вместе с файлами; импорт оставляет отметку «удалён»', async () => {
    const mine = await lesson({ mediaAssetId: await audio('mine') });
    const youtube = await lesson({ source: 'youtube', format: 'video', externalId: 'dQw4w9WgXcQ' });
    const fresh = await lesson({ mediaAssetId: await audio('fresh') });
    const c = await playlist({}, [fresh.id]);
    await trash().trashLesson(all(), mine.id);
    await trash().trashLesson(all(), youtube.id);
    await trash().trashPlaylist(teacher, c.id);
    clock = day(29);
    expect(await trash().purge()).toBe(0);
    await trash().trashLesson(all(), fresh.id);
    clock = day(31);
    expect(await trash().purge()).toBe(2); // свой урок и плейлист
    expect([...storage.objects.keys()].sort()).toEqual(['media/fresh', 'uploads/fresh']);
    const left = await db.select().from(contentItems);
    expect(left.map((r) => r.id).sort()).toEqual([youtube.id, fresh.id].sort());
    expect(await trash().restore(all(), 'lesson', youtube.id)).toMatchObject({ ok: false });
    expect(await trash().purge()).toBe(0);
  });
});

/** Начало JPEG с нужными сторонами: подпись, APP0 и заголовок кадра. */
function jpeg(width: number, height: number) {
  const b = new Uint8Array(60);
  b.set([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
  b.set([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255], 20);
  return b;
}

describe('страница плейлиста', () => {
  const editors = () => createPlaylistEditor(db, storage);
  const boss = () => ({ userId: teacher, canPublish: true });
  const helper = () => ({ userId: editor, canPublish: false });

  it('открытый плейлист переименовывает преподаватель, черновик — и помощник', async () => {
    const c = await playlist();
    const draft = await playlist({ status: 'draft' });
    const patch = {
      title: 'Новое',
      description: 'О чём',
      base: { title: 'Цикл', description: '' },
    };
    expect(await editors().update(helper(), c.id, patch)).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await editors().update(helper(), draft.id, patch)).toEqual({ ok: true });
    expect(await editors().update(boss(), c.id, patch)).toEqual({ ok: true });
    // второй человек открывал форму раньше
    expect(await editors().update(boss(), c.id, { ...patch, title: 'Другое' })).toEqual({
      ok: false,
      error: 'changed_elsewhere',
      current: { title: 'Новое', description: 'О чём' },
    });
    expect(
      await editors().update(boss(), c.id, { ...patch, title: ' ', base: patch }),
    ).toMatchObject({ error: 'title_required' });
  });

  it('добавить, переставить и убрать урок', async () => {
    const [a, b, d] = [await lesson(), await lesson(), await lesson()];
    const c = await playlist({}, [a!.id]);
    expect(await editors().addItems(editor, c.id, [d!.id, b!.id, a!.id, d!.id])).toEqual({
      ok: true,
      added: 2,
    });
    const ids = async () => (await editors().details(c.id))!.items.map((i) => i.id);
    expect(await ids()).toEqual([a!.id, d!.id, b!.id]);
    expect(await editors().reorder(editor, c.id, [b!.id, a!.id, d!.id], await ids())).toEqual({
      ok: true,
    });
    expect(await ids()).toEqual([b!.id, a!.id, d!.id]);
    for (const bad of [
      [b!.id, a!.id],
      [b!.id, b!.id, a!.id],
    ]) {
      expect(await editors().reorder(editor, c.id, bad, await ids())).toEqual({
        ok: false,
        error: 'changed',
      });
    }
    // второй человек открыл страницу раньше: чужую перестановку молча не стираем
    expect(
      await editors().reorder(editor, c.id, [d!.id, a!.id, b!.id], [a!.id, d!.id, b!.id]),
    ).toEqual({ ok: false, error: 'changed' });
    expect(await ids()).toEqual([b!.id, a!.id, d!.id]);
    // урок в корзине не мешает порядку и возвращается на своё место
    await trash().trashLesson(all(), a!.id);
    expect(await editors().reorder(editor, c.id, [d!.id, b!.id], await ids())).toEqual({
      ok: true,
    });
    await trash().restore(all(), 'lesson', a!.id);
    expect(await ids()).toEqual([d!.id, a!.id, b!.id]);
    expect(await editors().removeItem(editor, c.id, a!.id)).toEqual({ ok: true, position: 1 });
    expect(await ids()).toEqual([d!.id, b!.id]);
    expect(await createStudio(db).item(a!.id)).not.toBeNull();
  });

  it('обложка: только JPEG нужного размера, старая удаляется, аудиоуроки берут её себе', async () => {
    const good = jpeg(COVER.width, COVER.height);
    expect(isJpeg(good, COVER.width, COVER.height)).toBe(true);
    expect(isJpeg(jpeg(100, 100), COVER.width, COVER.height)).toBe(false);
    expect(isJpeg(new TextEncoder().encode('<svg onload=alert(1)>'), 960, 540)).toBe(false);
    const l = await lesson({ mediaAssetId: await audio(), ...live() });
    const c = await playlist({ kind: 'audio_series' }, [l.id]);
    expect(await editors().setCover(boss(), c.id, jpeg(1, 1))).toMatchObject({
      error: 'bad_cover',
    });
    expect(await editors().setCover(helper(), c.id, good)).toMatchObject({
      error: 'publish_needs_teacher',
    });
    await editors().setCover(boss(), c.id, good);
    const second = await editors().setCover(boss(), c.id, good);
    const covers = () => [...storage.objects.keys()].filter((k) => k.startsWith('covers/'));
    expect(covers()).toHaveLength(1);
    const url = second.ok ? `/media/cover/${second.coverAssetId}` : '';
    expect((await createLibrary(db).collection(c.slug))?.cover).toBe(url);
    expect((await createLibrary(db).lesson(l.slug))?.cover).toBe(url);
    expect((await createLibrary(db).latest(5))[0]?.cover).toBe(url);
    await editors().setCover(boss(), c.id, null);
    expect(covers()).toEqual([]);
    expect((await createLibrary(db).lesson(l.slug))?.cover).toBeNull();
  });
});

describe('поиск в «Материалах» и замена файла', () => {
  it('находит черновик по части слова, знаки % и _ — буквально', async () => {
    const a = await lesson({ title: { ru: 'Сира Пророка, урок 12' } });
    await lesson({ title: { ru: 'Таухид 100%' } });
    const c = await playlist({}, [a.id]);
    const find = async (query: string, notIn?: string) =>
      (await createStudio(db).list({ query, ...(notIn ? { notIn } : {}) })).length;
    expect(await find('сира 12')).toBe(1);
    expect(await find('СИРА')).toBe(1);
    expect(await find('сира таухид')).toBe(0);
    expect(await find('100%')).toBe(1);
    expect(await find('0%0')).toBe(0);
    expect(await find('сира', c.id)).toBe(0);
    expect(await find('')).toBe(2);
  });

  it('готовые черновики: без необработанных и уже опубликованных', async () => {
    const ready = await lesson({ mediaAssetId: await audio('r') });
    await lesson(); // без файла
    await lesson({ mediaAssetId: await audio('p'), ...live() });
    const broken = await audio('b');
    await db.update(mediaAssets).set({ status: 'failed' }).where(eq(mediaAssets.id, broken));
    await lesson({ mediaAssetId: broken });
    expect((await createStudio(db).readyDrafts()).map((l) => l.id)).toEqual([ready.id]);
  });

  it('битый файл заменяется, у опубликованного урока — нет', async () => {
    const l = await lesson({ mediaAssetId: await audio('old') });
    const next = await audio('new');
    expect(await createStudio(db).replaceAudio(teacher, l.id, next)).toEqual({
      ok: true,
      oldKeys: ['uploads/old', 'media/old'],
    });
    const other = await lesson();
    expect(await createStudio(db).replaceAudio(teacher, other.id, next)).toMatchObject({
      error: 'media_in_use',
    });
    expect(await createStudio(db).replaceAudio(editor, other.id, await audio('x'))).toMatchObject({
      error: 'media_not_found',
    });
    const shown = await lesson({ mediaAssetId: await audio('s'), ...live() });
    expect(await createStudio(db).replaceAudio(teacher, shown.id, await audio('y'))).toMatchObject({
      error: 'lesson_published',
    });
  });
});
