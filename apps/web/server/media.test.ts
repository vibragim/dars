import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createMemoryStorage } from '../test/memory-storage';
import { zip } from '../test/zip';
import { createMediaUploads, type MediaUploads } from './media';

let db: Database;
let stop: () => Promise<void>;
let uploads: MediaUploads;
let storage: ReturnType<typeof createMemoryStorage>;
let clock = new Date('2026-12-22T10:00:00Z');
const PART = 8;

async function newUser(role: 'teacher' | 'editor' | 'listener' = 'editor') {
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  return u!.id;
}
const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  storage = createMemoryStorage();
  uploads = createMediaUploads({ db, storage, now: () => clock, partSize: PART });
});
afterAll(async () => stop?.());

async function started(me: string, size = 20) {
  const r = await uploads.start(me, { name: 'урок.mp3', size, mime: 'audio/mpeg' });
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe('загрузка частями', () => {
  it('файл собирается из частей и встаёт в очередь на обработку', async () => {
    const me = await newUser();
    const up = await started(me);
    expect(up).toMatchObject({ partSize: PART, partCount: 3 });
    expect(await uploads.putPart(me, up.assetId, 1, bytes(8, 1))).toEqual({ ok: true });
    expect(await uploads.putPart(me, up.assetId, 2, bytes(8, 2))).toEqual({ ok: true });
    expect(await uploads.putPart(me, up.assetId, 3, bytes(4, 3))).toEqual({ ok: true });
    expect(await uploads.complete(me, up.assetId)).toEqual({ ok: true });
    const [row] = await db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, up.assetId));
    expect(row).toMatchObject({ status: 'uploaded', uploadId: null, sizeBytes: 20, kind: 'audio' });
    expect(row!.storageKey).toMatch(/^uploads\/[0-9a-f-]{36}$/); // имя файла в ключ не попадает
    expect([...storage.objects.get(row!.storageKey)!]).toEqual([
      ...bytes(8, 1),
      ...bytes(8, 2),
      ...bytes(4, 3),
    ]);
  });

  it('после обрыва видно, какие части уже дошли, и загрузку можно продолжить', async () => {
    const me = await newUser();
    const up = await started(me);
    await uploads.putPart(me, up.assetId, 1, bytes(8));
    await uploads.putPart(me, up.assetId, 3, bytes(4));
    expect(await uploads.state(me, up.assetId)).toMatchObject({
      ok: true,
      status: 'uploading',
      uploadedParts: [1, 3],
      partCount: 3,
    });
    expect(await uploads.complete(me, up.assetId)).toEqual({ ok: false, error: 'missing_parts' });
    await uploads.putPart(me, up.assetId, 2, bytes(8));
    expect(await uploads.complete(me, up.assetId)).toEqual({ ok: true });
    // повторное завершение безопасно
    expect(await uploads.complete(me, up.assetId)).toEqual({ ok: true });
  });

  it('неверный номер или размер части отклоняется', async () => {
    const me = await newUser();
    const up = await started(me);
    expect(await uploads.putPart(me, up.assetId, 0, bytes(8))).toEqual({
      ok: false,
      error: 'bad_part',
    });
    expect(await uploads.putPart(me, up.assetId, 4, bytes(8))).toEqual({
      ok: false,
      error: 'bad_part',
    });
    expect(await uploads.putPart(me, up.assetId, 1, bytes(7))).toEqual({
      ok: false,
      error: 'bad_size',
    });
    expect(await uploads.putPart(me, up.assetId, 3, bytes(8))).toEqual({
      ok: false,
      error: 'bad_size',
    });
  });

  it('чужую загрузку не видно и в неё нельзя писать', async () => {
    const me = await newUser();
    const other = await newUser();
    const up = await started(me);
    expect(await uploads.state(other, up.assetId)).toEqual({ ok: false, error: 'not_found' });
    expect(await uploads.putPart(other, up.assetId, 1, bytes(8))).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await uploads.complete(other, up.assetId)).toEqual({ ok: false, error: 'not_found' });
    expect(await uploads.abort(other, up.assetId)).toEqual({ ok: false, error: 'not_found' });
  });

  it('после завершения части больше не принимаются', async () => {
    const me = await newUser();
    const up = await started(me, 8);
    await uploads.putPart(me, up.assetId, 1, bytes(8));
    await uploads.complete(me, up.assetId);
    expect(await uploads.putPart(me, up.assetId, 1, bytes(8))).toEqual({
      ok: false,
      error: 'not_uploading',
    });
  });

  it('не больше 5 незавершённых загрузок у одного человека', async () => {
    const me = await newUser();
    for (let i = 0; i < 5; i++) await started(me);
    expect(await uploads.start(me, { name: 'a.mp3', size: 10, mime: 'audio/mpeg' })).toEqual({
      ok: false,
      error: 'too_many_uploads',
    });
  });

  it('шестая загрузка убирает самую старую брошенную (без частей больше часа), живые не трогает', async () => {
    const me = await newUser();
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await started(me));
    const [first] = await db
      .select({ uploadId: schema.mediaAssets.uploadId })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, open[0]!.assetId));
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 2 * 3600_000) })
      .where(eq(schema.mediaAssets.id, open[0]!.assetId));
    expect((await uploads.start(me, { name: 'a.mp3', size: 10, mime: 'audio/mpeg' })).ok).toBe(
      true,
    );
    expect(await uploads.state(me, open[0]!.assetId)).toEqual({ ok: false, error: 'not_found' });
    expect(storage.uploads.has(first!.uploadId!)).toBe(false);
    for (const u of open.slice(1)) expect((await uploads.state(me, u.assetId)).ok).toBe(true);
    // остальные живые: места снова нет
    expect(await uploads.start(me, { name: 'b.mp3', size: 10, mime: 'audio/mpeg' })).toEqual({
      ok: false,
      error: 'too_many_uploads',
    });
  });

  it('часть, которая идёт сейчас, оживляет брошенную загрузку: шестая её не уберёт', async () => {
    const me = await newUser();
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await started(me));
    const resumed = open[0]!;
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 2 * 3600_000) })
      .where(eq(schema.mediaAssets.id, resumed.assetId));
    const { uploadPart } = storage;
    let sixth: unknown;
    storage.uploadPart = async (...args) => {
      storage.uploadPart = uploadPart;
      // пока часть идёт в хранилище, в другой вкладке начинают шестую загрузку
      sixth = await uploads.start(me, { name: 'b.mp3', size: 10, mime: 'audio/mpeg' });
      return uploadPart(...args);
    };
    const put = await uploads.putPart(me, resumed.assetId, 1, bytes(8));
    storage.uploadPart = uploadPart;
    expect(put).toEqual({ ok: true });
    expect(sixth).toEqual({ ok: false, error: 'too_many_uploads' });
    expect(await uploads.state(me, resumed.assetId)).toMatchObject({
      ok: true,
      uploadedParts: [1],
    });
  });

  it('продолжение после перерыва оживляет загрузку уже при вопросе «какие части дошли»', async () => {
    const me = await newUser();
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await started(me));
    const resumed = open[0]!;
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 2 * 3600_000) })
      .where(eq(schema.mediaAssets.id, resumed.assetId));
    // браузер продолжает загрузку: спрашивает, какие части дошли, и шлёт первую часть —
    // на мобильной связи это минуты; тем временем в другой вкладке начинают шестую
    expect(await uploads.state(me, resumed.assetId)).toMatchObject({
      ok: true,
      status: 'uploading',
    });
    expect(await uploads.start(me, { name: 'b.mp3', size: 10, mime: 'audio/mpeg' })).toEqual({
      ok: false,
      error: 'too_many_uploads',
    });
    expect(await uploads.putPart(me, resumed.assetId, 1, bytes(8))).toEqual({ ok: true });
  });

  it('«завершить» оживляет брошенную загрузку: пока файл собирают, шестая её не уберёт', async () => {
    const me = await newUser();
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await started(me, 8));
    const resumed = open[0]!;
    await uploads.putPart(me, resumed.assetId, 1, bytes(8));
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 2 * 3600_000) })
      .where(eq(schema.mediaAssets.id, resumed.assetId));
    const { listParts } = storage;
    let sixth: unknown;
    storage.listParts = async (key, id) => {
      storage.listParts = listParts;
      sixth = await uploads.start(me, { name: 'b.mp3', size: 10, mime: 'audio/mpeg' });
      return listParts(key, id);
    };
    const done = await uploads.complete(me, resumed.assetId);
    storage.listParts = listParts;
    expect(done).toEqual({ ok: true });
    expect(sixth).toEqual({ ok: false, error: 'too_many_uploads' });
    const [row] = await db
      .select({ status: schema.mediaAssets.status })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, resumed.assetId));
    expect(row).toEqual({ status: 'uploaded' });
  });

  it('два одновременных «завершить» не ломаются', async () => {
    const me = await newUser();
    const up = await started(me, 8);
    await uploads.putPart(me, up.assetId, 1, bytes(8));
    const both = await Promise.all([
      uploads.complete(me, up.assetId),
      uploads.complete(me, up.assetId),
    ]);
    expect(both).toEqual([{ ok: true }, { ok: true }]);
  });

  it.each([
    [{ name: 'a.mp3', size: 0, mime: 'audio/mpeg' }, 'empty'],
    [{ name: 'a.mp3', size: 3 * 1024 ** 3, mime: 'audio/mpeg' }, 'too_large'],
    [{ name: 'a.html', size: 10, mime: 'text/html' }, 'unsupported'],
    [{ name: 'a.mp4', size: 10, mime: 'video/mp4' }, 'unsupported'],
  ])('отклоняет %o: %s', async (input, error) => {
    const me = await newUser();
    expect(await uploads.start(me, input)).toEqual({ ok: false, error });
  });

  it('длинное имя файла обрезается, управляющие символы убираются', async () => {
    const me = await newUser();
    const r = await uploads.start(me, { name: `\u0000${'я'.repeat(400)}.mp3`, size: 5, mime: '' });
    expect(r.ok).toBe(true);
    const [row] = await db
      .select({ name: schema.mediaAssets.originalName })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, (r as { assetId: string }).assetId));
    expect(row!.name).toHaveLength(255);
    expect(row!.name).not.toContain('\u0000');
  });

  it('отмена удаляет загрузку; брошенные больше 7 дней убираются сами', async () => {
    const me = await newUser();
    const a = await started(me);
    expect(await uploads.abort(me, a.assetId)).toEqual({ ok: true });
    expect(await uploads.state(me, a.assetId)).toEqual({ ok: false, error: 'not_found' });

    const b = await started(me);
    await uploads.putPart(me, b.assetId, 1, bytes(8));
    clock = new Date(clock.getTime() + 8 * 24 * 3600_000);
    const fresh = await started(me);
    const failed = await started(me, 8);
    await uploads.putPart(me, failed.assetId, 1, bytes(8));
    await uploads.complete(me, failed.assetId);
    await db
      .update(schema.mediaAssets)
      .set({ status: 'failed', updatedAt: new Date(clock.getTime() - 8 * 24 * 3600_000) })
      .where(eq(schema.mediaAssets.id, failed.assetId));
    const failedKey = `uploads/${failed.assetId}`;
    expect(storage.objects.has(failedKey)).toBe(true);
    expect(await uploads.cleanupStale()).toBeGreaterThanOrEqual(1); // и брошенные из других тестов
    expect(await uploads.state(me, b.assetId)).toEqual({ ok: false, error: 'not_found' });
    expect((await uploads.state(me, fresh.assetId)).ok).toBe(true);
    expect(storage.objects.has(failedKey)).toBe(false);
    expect(await uploads.state(me, failed.assetId)).toEqual({ ok: false, error: 'not_found' });
  });
});

describe('звук, который так и не поставили в урок', () => {
  it('через неделю убирается вместе с готовым файлом; занятый и новый остаются', async () => {
    const old = new Date(clock.getTime() - 8 * 24 * 3600_000);
    const file = async (
      name: string,
      over: Partial<typeof schema.mediaAssets.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(schema.mediaAssets)
        .values({
          kind: 'audio',
          status: 'ready',
          storageKey: `uploads/loose-${name}`,
          playbackKey: `media/loose-${name}`,
          mime: 'audio/mpeg',
          sizeBytes: 1,
          updatedAt: old,
          ...over,
        })
        .returning({ id: schema.mediaAssets.id });
      storage.objects.set(`uploads/loose-${name}`, new Uint8Array(1));
      storage.objects.set(`media/loose-${name}`, new Uint8Array(1));
      return row!.id;
    };
    await file('ready');
    await file('waiting', { status: 'uploaded' });
    await file('working', { status: 'processing' });
    await file('new', { updatedAt: clock });
    const used = await file('used');
    await db.insert(schema.contentItems).values({
      type: 'lesson',
      format: 'audio',
      slug: 'loose-used',
      title: { ru: 'Урок' },
      mediaAssetId: used,
    });
    await uploads.cleanupStale();
    const left = [...storage.objects.keys()].filter((k) => k.includes('loose-')).sort();
    expect(left).toEqual(
      ['new', 'used', 'working'].flatMap((n) => [`media/loose-${n}`, `uploads/loose-${n}`]).sort(),
    );
  });
});

describe('материалы: PDF и Word', () => {
  const enc = new TextEncoder();
  const PDF = enc.encode('%PDF-1.7\n%\u00e2\u00e3\n1 0 obj <<>> endobj\n%%EOF\n');
  const docx = (names = ['[Content_Types].xml', 'word/document.xml']) => zip(names);
  const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3, 4]);

  async function upload(me: string, name: string, data: Uint8Array) {
    const up = await uploads.start(me, {
      name,
      size: data.byteLength,
      mime: '',
      purpose: 'document',
    });
    if (!up.ok) return up;
    for (let n = 1; n <= up.partCount; n++) {
      const r = await uploads.putPart(me, up.assetId, n, data.slice((n - 1) * PART, n * PART));
      if (!r.ok) throw new Error(r.error);
    }
    const done = await uploads.complete(me, up.assetId);
    const [row] = await db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, up.assetId));
    return { ...done, row: row! };
  }

  it('PDF готов сразу после загрузки: проверка по содержимому, без очереди обработчика', async () => {
    const me = await newUser();
    const r = await upload(me, 'Конспект урока.pdf', PDF);
    expect(r).toMatchObject({ ok: true });
    expect((r as { row: object }).row).toMatchObject({
      kind: 'pdf',
      status: 'ready',
      mime: 'application/pdf',
      uploadId: null,
      originalName: 'Конспект урока.pdf',
    });
  });

  it('Word (.docx) готов сразу; тип определяет содержимое, а не имя файла', async () => {
    const me = await newUser();
    const word = await upload(me, 'Книга.docx', docx());
    expect((word as { row: object }).row).toMatchObject({
      kind: 'document',
      status: 'ready',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    // Word, названный .pdf, всё равно Word
    const renamed = await upload(me, 'на-самом-деле-word.pdf', docx());
    expect((renamed as { row: object }).row).toMatchObject({ kind: 'document', status: 'ready' });
  });

  it.each([
    [
      'страница под видом PDF',
      'x.pdf',
      enc.encode('<html><script>alert(1)</script></html>'),
      'not_document',
    ],
    ['старый Word', 'x.docx', OLE, 'old_word'],
    [
      'Word с макросами',
      'x.docx',
      docx(['[Content_Types].xml', 'word/document.xml', 'word/vbaProject.bin']),
      'word_macros',
    ],
  ])('%s отклоняется, файл удаляется из хранилища', async (_what, name, data, error) => {
    const me = await newUser();
    const r = (await upload(me, name, data)) as {
      ok: boolean;
      error?: string;
      row: { id: string; status: string; storageKey: string; processingError: string | null };
    };
    expect(r).toMatchObject({ ok: false, error });
    expect(r.row).toMatchObject({ status: 'failed', processingError: error });
    expect(storage.objects.has(r.row.storageKey)).toBe(false);
    // повторное «завершить» отвечает так же, а не «готово»
    expect(await uploads.complete(me, r.row.id)).toEqual({ ok: false, error });
  });

  it.each([
    [{ name: 'старый.doc', size: 10, mime: 'application/msword' }, 'old_word'],
    [{ name: 'с макросами.docm', size: 10, mime: '' }, 'word_macros'],
    [{ name: 'таблица.xlsx', size: 10, mime: '' }, 'unsupported'],
    [{ name: 'урок.mp3', size: 10, mime: 'audio/mpeg' }, 'unsupported'],
    [{ name: 'книга.pdf', size: 501 * 1024 ** 2, mime: 'application/pdf' }, 'too_large'],
  ])('материал %o сразу отклоняется: %s', async (input, error) => {
    const me = await newUser();
    expect(await uploads.start(me, { ...input, purpose: 'document' })).toEqual({
      ok: false,
      error,
    });
  });

  it('звук урока по-прежнему не принимает документы', async () => {
    const me = await newUser();
    expect(
      await uploads.start(me, { name: 'книга.pdf', size: 10, mime: 'application/pdf' }),
    ).toEqual({ ok: false, error: 'unsupported' });
  });

  it('загруженный, но не прикреплённый документ убирается через 7 дней; прикреплённый остаётся', async () => {
    const me = await newUser();
    const teacher = await newUser('teacher');
    const loose = (await upload(me, 'забыли.pdf', PDF)) as {
      row: { id: string; storageKey: string };
    };
    const kept = (await upload(me, 'к уроку.pdf', PDF)) as {
      row: { id: string; storageKey: string };
    };
    const [item] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'audio',
        slug: `attach-keep-${kept.row.id}`,
        title: { ru: 'Урок' },
      })
      .returning({ id: schema.contentItems.id });
    await db.insert(schema.attachments).values({
      contentItemId: item!.id,
      mediaAssetId: kept.row.id,
      title: { ru: 'К уроку' },
      position: 1,
      verifiedBy: teacher,
      verifiedAt: new Date(),
    });
    const old = new Date(clock.getTime() - 8 * 24 * 3600_000);
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: old })
      .where(inArray(schema.mediaAssets.id, [loose.row.id, kept.row.id]));
    await uploads.cleanupStale();
    const left = await db
      .select({ id: schema.mediaAssets.id })
      .from(schema.mediaAssets)
      .where(inArray(schema.mediaAssets.id, [loose.row.id, kept.row.id]));
    expect(left.map((r) => r.id)).toEqual([kept.row.id]);
    expect(storage.objects.has(loose.row.storageKey)).toBe(false);
    expect(storage.objects.has(kept.row.storageKey)).toBe(true);
  });

  it('PDF книги плейлиста (старое поле pdf_asset_id) очистка не трогает', async () => {
    const me = await newUser();
    const book = (await upload(me, 'книга.pdf', PDF)) as {
      row: { id: string; storageKey: string };
    };
    await db.insert(schema.collections).values({
      kind: 'playlist',
      slug: `book-${book.row.id}`,
      title: { ru: 'Книга' },
      pdfAssetId: book.row.id,
    });
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 8 * 24 * 3600_000) })
      .where(eq(schema.mediaAssets.id, book.row.id));
    await uploads.cleanupStale();
    expect(storage.objects.has(book.row.storageKey)).toBe(true);
  });

  it('проверка сорвалась после сборки файла: очистка убирает и собранный файл', async () => {
    const me = await newUser();
    const up = await uploads.start(me, {
      name: 'книга.pdf',
      size: PDF.byteLength,
      mime: '',
      purpose: 'document',
    });
    if (!up.ok) throw new Error(up.error);
    for (let n = 1; n <= up.partCount; n++) {
      await uploads.putPart(me, up.assetId, n, PDF.slice((n - 1) * PART, n * PART));
    }
    // хранилище не ответило на чтение при проверке — запрос упал, строка осталась «uploading»
    const get = storage.get;
    storage.get = async () => {
      throw new Error('timeout');
    };
    await expect(uploads.complete(me, up.assetId)).rejects.toThrow('timeout');
    storage.get = get;
    const key = `uploads/${up.assetId}`;
    expect(storage.objects.has(key)).toBe(true);
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 8 * 24 * 3600_000) })
      .where(eq(schema.mediaAssets.id, up.assetId));
    await uploads.cleanupStale();
    expect(storage.objects.has(key)).toBe(false);
  });

  it('повтор «завершить» после обрыва не удаляет файл, который первый запрос признал годным', async () => {
    const me = await newUser();
    const up = await uploads.start(me, {
      name: 'книга.pdf',
      size: PDF.byteLength,
      mime: '',
      purpose: 'document',
    });
    if (!up.ok) throw new Error(up.error);
    for (let n = 1; n <= up.partCount; n++) {
      await uploads.putPart(me, up.assetId, n, PDF.slice((n - 1) * PART, n * PART));
    }
    const { listParts, get } = storage;
    let first: unknown;
    storage.listParts = async (key, id) => {
      const parts = await listParts(key, id);
      storage.listParts = listParts;
      // пока этот запрос медлит, первый собирает файл и признаёт его годным
      first = await uploads.complete(me, up.assetId);
      // а у этого чтение файла при проверке не удалось
      storage.get = async () => null;
      return parts;
    };
    const second = await uploads.complete(me, up.assetId);
    storage.get = get;
    storage.listParts = listParts;
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(storage.objects.has(`uploads/${up.assetId}`)).toBe(true);
    const [row] = await db
      .select({ status: schema.mediaAssets.status })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, up.assetId));
    expect(row!.status).toBe('ready');
  });

  it('PDF ставят книгой плейлиста, пока идёт очистка: ссылка не обнуляется, файл остаётся', async () => {
    const me = await newUser();
    const book = (await upload(me, 'книга.pdf', PDF)) as {
      row: { id: string; storageKey: string };
    };
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(clock.getTime() - 8 * 24 * 3600_000) })
      .where(eq(schema.mediaAssets.id, book.row.id));
    const [playlist] = await db
      .insert(schema.collections)
      .values({ kind: 'playlist', slug: `book-race-${book.row.id}`, title: { ru: 'Книга' } })
      .returning({ id: schema.collections.id });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    let linked!: () => void;
    const isLinked = new Promise<void>((resolve) => (linked = resolve));
    // транзакция ставит файл книгой и ещё не закончилась: очистка её записи не видит
    const linking = db.transaction(async (tx) => {
      await tx
        .update(schema.collections)
        .set({ pdfAssetId: book.row.id })
        .where(eq(schema.collections.id, playlist!.id));
      linked();
      await hold;
    });
    await isLinked;
    const cleaning = uploads.cleanupStale();
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await linking;
    await cleaning;
    const [row] = await db
      .select({ pdf: schema.collections.pdfAssetId })
      .from(schema.collections)
      .where(eq(schema.collections.id, playlist!.id));
    expect(row!.pdf).toBe(book.row.id);
    expect(storage.objects.has(book.row.storageKey)).toBe(true);
  });

  it('файл прикрепили, пока шла очистка: он остаётся вместе с файлом в хранилище', async () => {
    const me = await newUser();
    const teacher = await newUser('teacher');
    const first = await started(me, 8); // брошенная загрузка — очистка возьмётся за неё первой
    const late = (await upload(me, 'поздно.pdf', PDF)) as {
      row: { id: string; storageKey: string };
    };
    const old = new Date(clock.getTime() - 8 * 24 * 3600_000);
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: old, createdAt: old })
      .where(eq(schema.mediaAssets.id, first.assetId));
    await db
      .update(schema.mediaAssets)
      .set({ updatedAt: new Date(old.getTime() + 1000), createdAt: new Date(old.getTime() + 1000) })
      .where(eq(schema.mediaAssets.id, late.row.id));
    const [item] = await db
      .insert(schema.contentItems)
      .values({
        type: 'lesson',
        format: 'audio',
        slug: `attach-race-${late.row.id}`,
        title: { ru: 'Урок' },
      })
      .returning({ id: schema.contentItems.id });
    // между выборкой и удалением файл прикрепляют к уроку
    const abort = storage.abortMultipart;
    storage.abortMultipart = async (key, id) => {
      await db.insert(schema.attachments).values({
        contentItemId: item!.id,
        mediaAssetId: late.row.id,
        title: { ru: 'Поздно' },
        position: 1,
        verifiedBy: teacher,
        verifiedAt: new Date(),
      });
      storage.abortMultipart = abort;
      return abort(key, id);
    };
    await uploads.cleanupStale();
    storage.abortMultipart = abort;
    const [row] = await db
      .select({ id: schema.mediaAssets.id })
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, late.row.id));
    expect(row?.id).toBe(late.row.id);
    expect(storage.objects.has(late.row.storageKey)).toBe(true);
    expect(await uploads.state(me, first.assetId)).toEqual({ ok: false, error: 'not_found' });
  });
});
