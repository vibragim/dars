import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import {
  createAttachments,
  MAX_ATTACHMENTS,
  removeDenied,
  renameDenied,
  type Attachments,
} from './attachments';
import { createLibrary, type Library } from './library';

let db: Database;
let stop: () => Promise<void>;
let storage: ReturnType<typeof createMemoryStorage>;
let attachments: Attachments;
let library: Library;
let teacher: string;
let editor: string;
let editor2: string;
let admin: string;
let section: string;
let n = 0;

// права из матрицы: content.publish — teacher; content.trash_own_draft — teacher и editor
const asTeacher = () => ({ userId: teacher, canPublish: true, canTrashOwnDraft: true });
const asEditor = () => ({ userId: editor, canPublish: false, canTrashOwnDraft: true });
const asEditor2 = () => ({ userId: editor2, canPublish: false, canTrashOwnDraft: true });
const asAdmin = () => ({ userId: admin, canPublish: false, canTrashOwnDraft: false });

async function user(role: 'teacher' | 'editor' | 'admin') {
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  return u!.id;
}

/** Загруженный и проверенный файл (как после uploads.complete). */
async function file(
  owner: string,
  opts: {
    kind?: 'pdf' | 'document' | 'audio';
    status?: 'ready' | 'failed' | 'uploading';
    name?: string;
  } = {},
) {
  const id = crypto.randomUUID();
  const kind = opts.kind ?? 'pdf';
  const status = opts.status ?? 'ready';
  await db.insert(schema.mediaAssets).values({
    id,
    kind,
    storageKey: `uploads/${id}`,
    mime: kind === 'pdf' ? 'application/pdf' : 'application/octet-stream',
    sizeBytes: 2048,
    status,
    originalName: opts.name ?? 'Конспект урока.pdf',
    createdBy: owner,
    ...(kind === 'audio' && status === 'ready' ? { playbackKey: `media/${id}.m4a` } : {}),
  });
  storage.objects.set(`uploads/${id}`, new Uint8Array([37, 80, 68, 70]));
  return id;
}

async function lesson(status: 'draft' | 'published' = 'published') {
  n += 1;
  const at = new Date(Date.now() - 3600_000);
  const [row] = await db
    .insert(schema.contentItems)
    .values({
      type: 'lesson',
      format: 'video',
      source: 'youtube',
      externalId: `att${String(n).padStart(8, '0')}`,
      sectionId: section,
      slug: `attachment-lesson-${n}`,
      title: { ru: `Урок ${n}` },
      status,
      ...(status === 'published' ? { publishedAt: at, verifiedBy: teacher, verifiedAt: at } : {}),
    })
    .returning({ id: schema.contentItems.id, slug: schema.contentItems.slug });
  return row!;
}

/** Плейлист с одним опубликованным уроком: пустой плейлист слушателю не виден. */
async function playlist(status: 'draft' | 'published' = 'published') {
  n += 1;
  const [row] = await db
    .insert(schema.collections)
    .values({
      kind: 'playlist',
      sectionId: section,
      slug: `attachment-playlist-${n}`,
      title: { ru: `Книга ${n}` },
      status,
    })
    .returning({ id: schema.collections.id, slug: schema.collections.slug });
  const first = await lesson();
  await db
    .insert(schema.collectionItems)
    .values({ collectionId: row!.id, contentItemId: first.id, position: 1 });
  return row!;
}

async function added(
  actor: { userId: string; canPublish: boolean; canTrashOwnDraft: boolean },
  owner: { lessonId: string } | { collectionId: string },
  input: { title?: string } = {},
) {
  const r = await attachments.add(actor, owner, { assetId: await file(actor.userId), ...input });
  if (!r.ok) throw new Error(r.error);
  return r.id;
}

async function row(id: string) {
  const [r] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, id));
  return r ?? null;
}

/** Записи журнала о материале (у каждого материала свой id — чужих записей нет). */
async function audits(entityId: string) {
  return db
    .select({
      action: schema.auditLog.action,
      actor: schema.auditLog.actorId,
      after: schema.auditLog.after,
    })
    .from(schema.auditLog)
    .where(eq(schema.auditLog.entityId, entityId))
    .orderBy(asc(schema.auditLog.at), asc(schema.auditLog.id));
}

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  storage = createMemoryStorage();
  attachments = createAttachments(db, storage);
  library = createLibrary(db);
  teacher = await user('teacher');
  editor = await user('editor');
  editor2 = await user('editor');
  admin = await user('admin');
  const [s] = await db
    .insert(schema.sections)
    .values({
      key: 'playlists',
      kind: 'playlists',
      navKey: 'lectures',
      label: { ru: 'Плейлисты' },
      position: 1,
    })
    .returning({ id: schema.sections.id });
  section = s!.id;
});
afterAll(async () => stop?.());

describe('материалы: кто добавляет и что видит слушатель', () => {
  it('файл преподавателя сразу виден слушателю, файл редактора и админа — после подтверждения', async () => {
    const l = await lesson();
    const mine = await added(asTeacher(), { lessonId: l.id });
    const byEditor = await added(asEditor(), { lessonId: l.id });
    const byAdmin = await added(asAdmin(), { lessonId: l.id });
    expect((await row(mine))!.verifiedBy).toBe(teacher);
    expect((await row(byEditor))!.verifiedBy).toBeNull();
    expect((await row(byAdmin))!.verifiedBy).toBeNull();

    const page = await library.lesson(l.slug);
    expect(page!.attachments.map((a) => a.id)).toEqual([mine]);
    expect(await library.attachmentFile(byEditor)).toBeNull();
    // команда видит неподтверждённый файл в предпросмотре
    expect(await library.attachmentFile(byEditor, { preview: true })).toMatchObject({
      key: expect.stringMatching(/^uploads\//),
      kind: 'pdf',
      published: false,
    });

    expect(await attachments.verify(teacher, byEditor, (await row(byEditor))!.updatedAt)).toEqual({
      ok: true,
    });
    expect((await library.lesson(l.slug))!.attachments.map((a) => a.id)).toEqual([mine, byEditor]);
    expect(await library.attachmentFile(byEditor)).toMatchObject({ published: true });
    const log = await audits(byEditor);
    expect(log.map((a) => a.action)).toEqual(['attachment.add', 'attachment.verify']);
    // в журнале название в том же виде, что у переименования: { язык: текст }, без почты и имён
    expect(log[0]!.after).toEqual({
      owner: { lessonId: l.id },
      title: { ru: 'Конспект урока' },
      verified: false,
    });
    // повторное подтверждение ничего не меняет
    const verifiedAt = (await row(byEditor))!.verifiedAt;
    expect(await attachments.verify(teacher, byEditor, new Date(0))).toEqual({ ok: true });
    expect((await row(byEditor))!.verifiedAt).toEqual(verifiedAt);
  });

  it('у неопубликованного урока или плейлиста материалы слушателю не отдаются', async () => {
    const draft = await lesson('draft');
    const id = await added(asTeacher(), { lessonId: draft.id });
    expect(await library.attachmentFile(id)).toBeNull();
    expect(await library.attachmentFile(id, { preview: true })).toMatchObject({ published: false });

    const hidden = await playlist('draft');
    const p = await added(asTeacher(), { collectionId: hidden.id });
    expect(await library.attachmentFile(p)).toBeNull();
    // удалённый урок не открывается даже в предпросмотре
    await db
      .update(schema.contentItems)
      .set({ deletedAt: new Date() })
      .where(eq(schema.contentItems.id, draft.id));
    expect(await library.attachmentFile(id, { preview: true })).toBeNull();
  });

  it('плейлист без видимых уроков и удалённый плейлист: материалы не отдаются', async () => {
    const p = await playlist();
    const id = await added(asTeacher(), { collectionId: p.id });
    expect(await library.attachmentFile(id)).toMatchObject({ published: true });
    // единственный урок плейлиста сняли с публикации — плейлист слушателю не виден
    const [only] = await db
      .select({ id: schema.collectionItems.contentItemId })
      .from(schema.collectionItems)
      .where(eq(schema.collectionItems.collectionId, p.id));
    await db
      .update(schema.contentItems)
      .set({ deletedAt: new Date() })
      .where(eq(schema.contentItems.id, only!.id));
    expect(await library.attachmentFile(id)).toBeNull();
    expect(await library.attachmentFile(id, { preview: true })).toMatchObject({ published: false });
    // удалённый плейлист не открывается и в предпросмотре
    await db
      .update(schema.collections)
      .set({ deletedAt: new Date() })
      .where(eq(schema.collections.id, p.id));
    expect(await library.attachmentFile(id, { preview: true })).toBeNull();
  });

  it('материалы плейлиста видны на его странице, по порядку', async () => {
    const p = await playlist();
    const a = await added(asTeacher(), { collectionId: p.id }, { title: 'Книга целиком' });
    const b = await added(asTeacher(), { collectionId: p.id }, { title: 'Оглавление' });
    await added(asEditor(), { collectionId: p.id }, { title: 'Черновик' });
    const page = await library.collection(p.slug);
    expect(page!.attachments.map((x) => [x.id, x.title.ru])).toEqual([
      [a, 'Книга целиком'],
      [b, 'Оглавление'],
    ]);
    expect(page!.attachments[0]).toMatchObject({ kind: 'pdf', sizeBytes: 2048 });
    expect(await library.attachmentFile(a)).toMatchObject({ published: true, kind: 'pdf' });

    // и в его уроке — отдельно от материалов самого урока (ADR 0028)
    const inLesson = await library.lesson(page!.items[0]!.slug, p.slug);
    expect(inLesson!.attachments).toEqual([]);
    expect(inLesson!.collection!.attachments).toEqual(page!.attachments);
  });

  it('название по умолчанию — имя файла без расширения; своё название обрезается до 200 символов', async () => {
    const l = await lesson();
    const def = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      {
        assetId: await file(teacher, { name: '  Глава 3. Ислам.docx ', kind: 'document' }),
      },
    );
    expect((await row((def as { id: string }).id))!.title).toEqual({ ru: 'Глава 3. Ислам' });
    const long = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      {
        assetId: await file(teacher),
        title: `  ${'я'.repeat(300)}  `,
      },
    );
    expect((await row((long as { id: string }).id))!.title.ru).toHaveLength(200);
  });

  it('эмодзи на границе 200 символов не ломает сохранение (ни в названии, ни в имени файла)', async () => {
    const l = await lesson();
    const typed = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      { assetId: await file(teacher), title: 'а'.repeat(199) + '📖 хвост' },
    );
    expect(typed.ok).toBe(true);
    const title = (await row((typed as { id: string }).id))!.title.ru!;
    expect(Array.from(title)).toHaveLength(200);
    expect(title.endsWith('📖')).toBe(true);

    const named = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      { assetId: await file(teacher, { name: `${'б'.repeat(199)}📖📖.pdf` }) },
    );
    expect(named.ok).toBe(true);
    // одиночная половинка пары из запроса — не 500, а замена на U+FFFD
    const lone = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      { assetId: await file(teacher), title: 'Конспект \ud800' },
    );
    expect((await row((lone as { id: string }).id))!.title.ru).toBe('Конспект \ufffd');
    expect(
      await attachments.rename(asTeacher(), (lone as { id: string }).id, 'в'.repeat(199) + '📖'),
    ).toEqual({ ok: true });
  });
});

describe('материалы: что нельзя прикрепить', () => {
  it('чужой, неготовый, отклонённый файл и звук не прикрепляются', async () => {
    const l = await lesson();
    for (const assetId of [
      await file(teacher), // чужой для редактора
      await file(editor, { status: 'uploading' }),
      await file(editor, { status: 'failed' }),
      await file(editor, { kind: 'audio' }),
    ]) {
      expect(await attachments.add(asEditor(), { lessonId: l.id }, { assetId })).toEqual({
        ok: false,
        error: 'media_not_found',
      });
    }
  });

  it('один файл — один материал', async () => {
    const l = await lesson();
    const assetId = await file(teacher);
    expect((await attachments.add(asTeacher(), { lessonId: l.id }, { assetId })).ok).toBe(true);
    const other = await lesson();
    expect(await attachments.add(asTeacher(), { lessonId: other.id }, { assetId })).toEqual({
      ok: false,
      error: 'media_in_use',
    });
  });

  it('повтор того же «добавить» после обрыва связи — успех, второй копии нет', async () => {
    const l = await lesson();
    const assetId = await file(teacher);
    const first = await attachments.add(
      asTeacher(),
      { lessonId: l.id },
      { assetId, title: 'Конспект' },
    );
    expect(first).toMatchObject({ ok: true, title: 'Конспект' });
    // ответ не дошёл до браузера; название поправили и повторили запрос: файл уже
    // добавлен, и в ответе его настоящее название, а не новое
    expect(
      await attachments.add(asTeacher(), { lessonId: l.id }, { assetId, title: 'Конспект 2' }),
    ).toEqual(first);
    const rows = await db
      .select({ id: schema.attachments.id })
      .from(schema.attachments)
      .where(eq(schema.attachments.mediaAssetId, assetId));
    expect(rows).toHaveLength(1);
  });

  it('пока файл добавляют, слушатель может сохранить место в этом уроке', async () => {
    const l = await lesson();
    const assetId = await file(teacher);
    const listener = await user('editor');
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => (held = resolve));
    // файл занят другим запросом: «добавить» уже взяло урок и ждёт файл
    const other = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.mediaAssets.id })
        .from(schema.mediaAssets)
        .where(eq(schema.mediaAssets.id, assetId))
        .for('update');
      held();
      await hold;
    });
    await isHeld;
    const adding = attachments.add(asTeacher(), { lessonId: l.id }, { assetId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // запись о месте прослушивания ссылается на урок (проверка внешнего ключа
    // берёт его строку) и не должна ждать конца чужого добавления
    const progress = db
      .insert(schema.playbackPositions)
      .values({
        userId: listener,
        contentItemId: l.id,
        positionSec: 10,
        clientUpdatedAt: new Date(),
      })
      .then(() => 'saved');
    const winner = await Promise.race([
      progress,
      new Promise((resolve) => setTimeout(() => resolve('blocked'), 1500)),
    ]);
    release();
    await other;
    await progress;
    expect(winner).toBe('saved');
    expect((await adding).ok).toBe(true);
  });

  it('урок или плейлист должен существовать и не быть удалённым', async () => {
    const l = await lesson();
    await db
      .update(schema.contentItems)
      .set({ deletedAt: new Date() })
      .where(eq(schema.contentItems.id, l.id));
    for (const owner of [
      { lessonId: l.id },
      { lessonId: crypto.randomUUID() },
      { collectionId: crypto.randomUUID() },
    ]) {
      expect(await attachments.add(asTeacher(), owner, { assetId: await file(teacher) })).toEqual({
        ok: false,
        error: 'not_found',
      });
    }
  });

  it(`не больше ${MAX_ATTACHMENTS} материалов у урока`, async () => {
    const l = await lesson();
    for (let i = 0; i < MAX_ATTACHMENTS; i++) await added(asTeacher(), { lessonId: l.id });
    expect(
      await attachments.add(asTeacher(), { lessonId: l.id }, { assetId: await file(teacher) }),
    ).toEqual({ ok: false, error: 'too_many' });
  });
});

describe('материалы: правила для кнопок кабинета (те же, что у сервиса)', () => {
  const me = 'u-me';
  const actor = (canPublish: boolean, canTrashOwnDraft: boolean) => ({
    userId: me,
    canPublish,
    canTrashOwnDraft,
  });
  const teacherA = actor(true, true);
  const editorA = actor(false, true);
  const adminA = actor(false, false);
  it.each([
    ['преподаватель, подтверждённый', teacherA, true, 'u-other', null, null],
    ['преподаватель, чужой неподтверждённый', teacherA, false, 'u-other', null, null],
    ['редактор, свой неподтверждённый', editorA, false, me, null, null],
    ['редактор, чужой неподтверждённый', editorA, false, 'u-other', null, 'forbidden'],
    ['редактор, автор неизвестен', editorA, false, null, null, 'forbidden'],
    [
      'редактор, подтверждённый',
      editorA,
      true,
      me,
      'publish_needs_teacher',
      'publish_needs_teacher',
    ],
    ['админ, свой неподтверждённый', adminA, false, me, null, 'forbidden'],
    ['админ, подтверждённый', adminA, true, me, 'publish_needs_teacher', 'publish_needs_teacher'],
  ] as const)('%s', (_, who, verified, createdBy, rename, remove) => {
    expect(renameDenied(who, { verified })).toBe(rename);
    expect(removeDenied(who, { verified, createdBy })).toBe(remove);
  });
});

describe('материалы: правка, порядок, удаление', () => {
  it('редактор переименовывает свой неподтверждённый файл, но не подтверждённый', async () => {
    const l = await lesson();
    const draft = await added(asEditor(), { lessonId: l.id });
    expect(await attachments.rename(asEditor(), draft, '  Конспект  ')).toEqual({ ok: true });
    expect((await row(draft))!.title).toEqual({ ru: 'Конспект' });
    expect(await attachments.rename(asEditor(), draft, '   ')).toEqual({
      ok: false,
      error: 'title_required',
    });

    const verified = await added(asTeacher(), { lessonId: l.id });
    expect(await attachments.rename(asEditor(), verified, 'Другое')).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
  });

  it('преподаватель переименовывает подтверждённый файл и подтверждает его заново', async () => {
    const l = await lesson();
    const id = await added(asTeacher(), { lessonId: l.id });
    const before = (await row(id))!.verifiedAt!;
    expect(await attachments.rename(asTeacher(), id, 'Новое название')).toEqual({ ok: true });
    const after = await row(id);
    expect(after!.title).toEqual({ ru: 'Новое название' });
    expect(after!.verifiedBy).toBe(teacher);
    expect(after!.verifiedAt!.getTime()).toBeGreaterThan(before.getTime());
    // то же название — без записи в журнал
    expect(await attachments.rename(asTeacher(), id, 'Новое название')).toEqual({ ok: true });
    expect((await audits(id)).map((a) => a.action)).toEqual([
      'attachment.add',
      'attachment.rename',
    ]);
  });

  it('преподаватель переименовал файл помощника — файл всё ещё ждёт подтверждения', async () => {
    const l = await lesson();
    const draft = await added(asEditor(), { lessonId: l.id });
    expect(await attachments.rename(asTeacher(), draft, 'Поправил название')).toEqual({ ok: true });
    expect((await row(draft))!.verifiedAt).toBeNull();
  });

  it('порядок меняется кнопками «выше» и «ниже»; у края ничего не происходит', async () => {
    const l = await lesson();
    const [a, b, c] = [
      await added(asTeacher(), { lessonId: l.id }, { title: 'A' }),
      await added(asEditor(), { lessonId: l.id }, { title: 'B' }),
      await added(asTeacher(), { lessonId: l.id }, { title: 'C' }),
    ];
    const order = async () =>
      (await attachments.forStudio({ lessonId: l.id })).map((x) => x.title.ru);
    expect(await order()).toEqual(['A', 'B', 'C']);
    // порядок — не содержание: подтверждённые файлы двигает и редактор (право content.edit)
    expect(await attachments.move(c!, 'up')).toEqual({ ok: true });
    expect(await order()).toEqual(['A', 'C', 'B']);
    expect(await attachments.move(a!, 'up')).toEqual({ ok: true });
    expect(await attachments.move(b!, 'down')).toEqual({ ok: true });
    expect(await order()).toEqual(['A', 'C', 'B']);
    expect(await attachments.move(a!, 'down')).toEqual({ ok: true });
    expect(await order()).toEqual(['C', 'A', 'B']);
    const positions = (await attachments.forStudio({ lessonId: l.id })).map((x) => x.position);
    expect(positions).toEqual([1, 2, 3]);
  });

  it('одновременные перестановки в одном списке не мешают друг другу', async () => {
    const l = await lesson();
    const ids: string[] = [];
    for (const t of ['A', 'B', 'C', 'D'])
      ids.push(await added(asTeacher(), { lessonId: l.id }, { title: t }));
    for (let round = 0; round < 10; round++) {
      const results = await Promise.allSettled([
        attachments.move(ids[0]!, round % 2 ? 'up' : 'down'),
        attachments.move(ids[3]!, round % 2 ? 'down' : 'up'),
        attachments.move(ids[1]!, 'down'),
      ]);
      expect(results.map((r) => (r.status === 'fulfilled' ? r.value : String(r.reason)))).toEqual([
        { ok: true },
        { ok: true },
        { ok: true },
      ]);
    }
    const positions = (await attachments.forStudio({ lessonId: l.id })).map((x) => x.position);
    expect(positions).toEqual([1, 2, 3, 4]);
  });

  it('неподтверждённый файл удаляет его автор-редактор или преподаватель; чужой — нет; админ — нет', async () => {
    const l = await lesson();
    const byEditor2 = await added(asEditor2(), { lessonId: l.id });
    expect(await attachments.remove(asEditor(), byEditor2)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    const byAdmin = await added(asAdmin(), { lessonId: l.id });
    // у админа нет права content.trash_own_draft — как и с черновиками уроков
    expect(await attachments.remove(asAdmin(), byAdmin)).toEqual({ ok: false, error: 'forbidden' });
    expect(await row(byAdmin)).not.toBeNull();
    expect(await attachments.remove(asEditor2(), byEditor2)).toEqual({ ok: true });
    expect(await attachments.remove(asTeacher(), byAdmin)).toEqual({ ok: true });
  });

  it('неподтверждённый файл удаляет и редактор; подтверждённый — только преподаватель', async () => {
    const l = await lesson();
    const draft = await added(asEditor(), { lessonId: l.id });
    const draftKey = `uploads/${(await row(draft))!.mediaAssetId}`;
    expect(await attachments.remove(asEditor(), draft)).toEqual({ ok: true });
    expect(await row(draft)).toBeNull();
    expect(storage.objects.has(draftKey)).toBe(false);
    const [asset] = await db
      .select({ id: schema.mediaAssets.id })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.storageKey, draftKey));
    expect(asset).toBeUndefined();

    const verified = await added(asTeacher(), { lessonId: l.id });
    expect(await attachments.remove(asEditor(), verified)).toEqual({
      ok: false,
      error: 'publish_needs_teacher',
    });
    expect(await attachments.remove(asTeacher(), verified)).toEqual({ ok: true });
    expect(await row(verified)).toBeNull();
    expect((await audits(verified)).map((a) => [a.action, a.actor])).toEqual([
      ['attachment.add', teacher],
      ['attachment.remove', teacher],
    ]);
    expect(await attachments.remove(asTeacher(), verified)).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('хранилище не ответило при удалении: материал удалён, в журнал сервера — только ключ файла', async () => {
    const l = await lesson();
    const id = await added(asTeacher(), { lessonId: l.id }, { title: 'Тайный конспект' });
    const key = `uploads/${(await row(id))!.mediaAssetId}`;
    const failing = vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('S3 недоступно'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await attachments.remove(asTeacher(), id)).toEqual({ ok: true });
      expect(await row(id)).toBeNull();
      expect(log).toHaveBeenCalledTimes(1);
      const line = log.mock.calls[0]!.map(String).join(' ');
      expect(line).toContain(key); // по ключу файл найдут и удалят вручную
      expect(line).not.toMatch(/Тайный|Конспект/);
    } finally {
      failing.mockRestore();
      log.mockRestore();
    }
  });

  it('подтверждается та версия, которую видел преподаватель', async () => {
    const l = await lesson();
    const id = await added(asEditor(), { lessonId: l.id }, { title: 'Конспект' });
    const [seen] = await attachments.forStudio({ lessonId: l.id });
    // пока преподаватель смотрел, помощник переименовал файл
    expect(await attachments.rename(asEditor(), id, 'Совсем другое название')).toEqual({
      ok: true,
    });
    expect(await attachments.verify(teacher, id, seen!.updatedAt)).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await row(id))!.verifiedAt).toBeNull();
    // перестановка — не правка: версия та же
    await added(asTeacher(), { lessonId: l.id });
    const [fresh] = await attachments.forStudio({ lessonId: l.id });
    expect(await attachments.move(id, 'down')).toEqual({ ok: true });
    expect(await attachments.verify(teacher, id, fresh!.updatedAt)).toEqual({ ok: true });
    expect((await row(id))!.verifiedBy).toBe(teacher);
    // повторное подтверждение ничего не меняет и не спорит с версией
    expect(await attachments.verify(teacher, id, new Date(0))).toEqual({ ok: true });
  });

  it('несуществующий материал: not_found для всех действий', async () => {
    const missing = crypto.randomUUID();
    expect(await attachments.rename(asTeacher(), missing, 'X')).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await attachments.move(missing, 'up')).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await attachments.verify(teacher, missing, new Date())).toEqual({
      ok: false,
      error: 'not_found',
    });
  });
});
