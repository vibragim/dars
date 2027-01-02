import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import { COVER } from './cover-file';
import { createLessonCover } from './lesson-cover';
import { createLibrary } from './library';
import { createStudio } from './studio';
import { createTrash } from './trash';

const { collections, collectionItems, contentItems, mediaAssets } = schema;
let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;
let n = 0;
const storage = createMemoryStorage();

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

const boss = () => ({ userId: teacher, canPublish: true });
const helper = () => ({ userId: editor, canPublish: false });
const studio = () => createStudio(db);
const covers = () => createLessonCover(db, storage);
const files = () => [...storage.objects.keys()].filter((k) => k.startsWith('covers/'));

/** Урок из YouTube: его можно показать сразу. */
async function lesson(title: string, over: Partial<typeof contentItems.$inferInsert> = {}) {
  n += 1;
  const [row] = await db
    .insert(contentItems)
    .values({
      type: 'lesson',
      format: 'video',
      source: 'youtube',
      externalId: `video${String(n).padStart(6, '0')}`,
      slug: `l-${n}`,
      title: { ru: title },
      createdBy: teacher,
      createdAt: new Date(Date.UTC(2026, 0, n)),
      ...over,
    })
    .returning({ id: contentItems.id, slug: contentItems.slug });
  return row!;
}
async function playlist(title: string, lessons: string[]) {
  const [c] = await db
    .insert(collections)
    .values({ kind: 'playlist', slug: crypto.randomUUID(), title: { ru: title } })
    .returning({ id: collections.id });
  await db
    .insert(collectionItems)
    .values(
      lessons.map((contentItemId, position) => ({ collectionId: c!.id, contentItemId, position })),
    );
  return c!.id;
}
/** Начало JPEG с нужными сторонами: подпись, APP0 и заголовок кадра. */
function jpeg(width: number = COVER.width, height: number = COVER.height) {
  const b = new Uint8Array(60);
  b.set([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
  b.set([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255], 20);
  return b;
}
const seenOf = async (id: string) => (await studio().item(id))!.seen;
const statusOf = async (id: string) => (await studio().item(id))!.status;

describe('своя обложка урока', () => {
  it('черновик меняет помощник, опубликованный урок — только преподаватель, с новой подписью', async () => {
    const l = await lesson('Обложка');
    const first = await covers().set(helper(), l.id, jpeg());
    expect(first).toMatchObject({ ok: true });
    await studio().publish(teacher, l.id);
    expect(await covers().set(helper(), l.id, jpeg())).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await covers().set(helper(), l.id, null)).toMatchObject({ ok: false });
    const signed = async () =>
      (
        await db
          .select({ by: contentItems.verifiedBy, at: contentItems.verifiedAt })
          .from(contentItems)
          .where(eq(contentItems.id, l.id))
      )[0]!;
    const before = await signed();
    const second = await covers().set(boss(), l.id, jpeg());
    if (!second.ok) throw new Error(second.error);
    expect((await signed()).at!.getTime()).toBeGreaterThan(before.at!.getTime());
    // прежний файл удалён, слушатель видит новую картинку
    expect(files()).toEqual([`covers/${second.coverAssetId}.jpg`]);
    expect((await createLibrary(db).lesson(l.slug))?.cover).toBe(
      `/media/cover/${second.coverAssetId}`,
    );
    expect(await covers().set(boss(), l.id, null)).toMatchObject({ ok: true, coverAssetId: null });
    expect(files()).toEqual([]);
    expect((await createLibrary(db).lesson(l.slug))?.cover).toMatch(/^\/media\/yt\//);
  });

  it('не та картинка, нет урока, нет хранилища — отказ, лишних файлов не остаётся', async () => {
    const l = await lesson('Без обложки');
    expect(await covers().set(boss(), l.id, jpeg(100, 100))).toEqual({
      ok: false,
      error: 'bad_cover',
    });
    expect(await covers().set(boss(), crypto.randomUUID(), jpeg())).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await createLessonCover(db, null).set(boss(), l.id, jpeg())).toEqual({
      ok: false,
      error: 'storage_not_configured',
    });
    expect(files()).toEqual([]);
  });

  it('версия урока меняется с обложкой: со старой его не показать (ADR 0025)', async () => {
    const l = await lesson('Версия');
    const seen = await seenOf(l.id);
    const r = await covers().set(helper(), l.id, jpeg(), seen);
    expect(r).toMatchObject({ ok: true, seen: await seenOf(l.id) });
    expect(await studio().publish(teacher, l.id, seen)).toEqual({ ok: false, error: 'changed' });
    // правка поверх чужой новой версии не даёт
    expect(await covers().set(boss(), l.id, jpeg(), seen)).toMatchObject({ ok: true, seen: null });
    expect(await studio().publish(teacher, l.id, await seenOf(l.id))).toEqual({ ok: true });
  });

  it('вместе с уроком из корзины исчезает и его обложка', async () => {
    const l = await lesson('В корзину');
    const keep = files();
    await covers().set(boss(), l.id, jpeg());
    expect(files()).toHaveLength(keep.length + 1);
    let now = new Date();
    const trash = createTrash(db, storage, () => now);
    await trash.trashLesson({ userId: teacher, scope: 'all' }, l.id);
    now = new Date(now.getTime() + 31 * 86_400_000);
    await trash.purge();
    expect(files()).toEqual(keep);
    const left = await db.select({ id: mediaAssets.id }).from(mediaAssets);
    expect(left).toHaveLength(keep.length);
  });
});

describe('сохранить и сразу показать', () => {
  it('update с версией отдаёт следующую; если урок успели изменить — null', async () => {
    const l = await lesson('Один');
    const seen = await seenOf(l.id);
    const r = await studio().update(boss(), l.id, { title: 'Два', seen });
    expect(r).toEqual({ ok: true, seen: await seenOf(l.id) });
    // описание изменил помощник: конфликта полей нет, но преподаватель его не видел
    await studio().update(helper(), l.id, { description: 'Другое' });
    const now = (r as { seen: string }).seen;
    expect(await studio().update(boss(), l.id, { title: 'Три', seen: now })).toEqual({
      ok: true,
      seen: null,
    });
    // без правок версия та же
    const last = await seenOf(l.id);
    expect(await studio().update(boss(), l.id, { title: 'Три', seen: last })).toEqual({
      ok: true,
      seen: last,
    });
  });

  it('новый аудиоурок сразу отдаёт свою версию, обработка файла её не меняет', async () => {
    const id = crypto.randomUUID();
    await db.insert(mediaAssets).values({
      id,
      kind: 'audio',
      storageKey: `uploads/${id}`,
      mime: 'audio/mpeg',
      sizeBytes: 10,
      status: 'uploaded',
      createdBy: teacher,
    });
    const r = await studio().createAudioLesson(teacher, {
      title: 'Аудио',
      collectionId: null,
      assetId: id,
    });
    if (!r.ok) throw new Error(r.error);
    expect(await studio().mediaOf([r.id, crypto.randomUUID()])).toEqual([
      { id: r.id, media: 'uploaded' },
    ]);
    expect((await studio().publish(teacher, r.id, r.seen)).ok).toBe(false);
    await db
      .update(mediaAssets)
      .set({ status: 'ready', playbackKey: 'media/x', durationSec: 5 })
      .where(eq(mediaAssets.id, id));
    expect(await studio().publish(teacher, r.id, r.seen)).toEqual({ ok: true });
  });

  it('из «На сайте» — в черновик или в скрытые, и между ними', async () => {
    const l = await lesson('Доступ');
    await studio().publish(teacher, l.id);
    for (const to of ['draft', 'archived', 'draft'] as const) {
      expect(await studio().unpublish(teacher, l.id, to)).toEqual({ ok: true });
      expect(await statusOf(l.id)).toBe(to);
      expect(await createLibrary(db).lesson(l.slug)).toBeNull();
    }
    // подпись снята: без новой базу не обойти
    await expect(
      db.update(contentItems).set({ status: 'published' }).where(eq(contentItems.id, l.id)),
    ).rejects.toThrow();
  });
});

describe('список «Материалов»', () => {
  it('соседи — по порядку списка, даже если сам урок под фильтр уже не подходит', async () => {
    const mark = 'соседи';
    const a = await lesson(`${mark} а`);
    const b = await lesson(`${mark} б`);
    const c = await lesson(`${mark} в`);
    const same = new Date(Date.UTC(2027, 0, 1));
    await db.update(contentItems).set({ createdAt: same }).where(eq(contentItems.id, b.id));
    await db.update(contentItems).set({ createdAt: same }).where(eq(contentItems.id, c.id));
    const filter = { query: mark, status: 'draft' as const };
    const order = (await studio().list(filter)).map((i) => i.id);
    expect(order).toHaveLength(3);
    const walk = async (f: typeof filter & { collectionId?: string }, list: string[]) => {
      for (const [i, id] of list.entries()) {
        expect(await studio().neighbours(id, f)).toEqual({
          previous: list[i - 1] ?? null,
          next: list[i + 1] ?? null,
        });
      }
    };
    await walk(filter, order);
    // в плейлисте порядок свой
    const list = await playlist('Порядок', [c.id, a.id, b.id]);
    await walk({ ...filter, collectionId: list }, [c.id, a.id, b.id]);
    await studio().publish(teacher, a.id);
    expect(await studio().neighbours(a.id, { ...filter, collectionId: list })).toEqual({
      previous: c.id,
      next: b.id,
    });
    expect(await studio().neighbours(crypto.randomUUID(), filter)).toEqual({
      previous: null,
      next: null,
    });
  });

  it('поиск находит уроки и по названию плейлиста, но не по ключам языка', async () => {
    const a = await lesson('Введение');
    await playlist('Жизнеописание пророков', [a.id]);
    const found = async (query: string, wide = true) =>
      (await studio().list({ query, ...(wide ? { inTitlesOfPlaylists: true } : {}) })).map(
        (i) => i.id,
      );
    expect(await found('жизнеописание')).toEqual([a.id]);
    expect(await found('введение пророков')).toEqual([a.id]);
    expect(await found('жизнеописание', false)).toEqual([]);
    expect(await found('ru')).toEqual([]);
    expect(await found('жизнеописание%')).toEqual([]);
    expect(await studio().countLessons({ query: 'жизнеописание', inTitlesOfPlaylists: true })).toBe(
      1,
    );
  });
});
