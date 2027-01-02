import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import { startTestDb } from '../test/db';
import { createLibrary, type Library } from './library';

let db: Database;
let stop: () => Promise<void>;
let lib: Library;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  lib = createLibrary(db);
  const [teacher] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  const pub = {
    status: 'published' as const,
    publishedAt: new Date('2026-12-01'),
    verifiedBy: teacher!.id,
    verifiedAt: new Date('2026-12-01'),
  };
  const [visible, hidden] = await db
    .insert(schema.sections)
    .values([
      {
        key: 'playlists',
        kind: 'playlists',
        navKey: 'lectures',
        label: { ru: 'Плейлисты' },
        position: 0,
      },
      {
        key: 'hidden',
        kind: 'videos',
        navKey: 'lectures',
        label: { ru: 'Скрытый' },
        position: 1,
        visible: false,
      },
    ])
    .returning({ id: schema.sections.id });
  const lesson = (
    slug: string,
    title: string,
    extra: Partial<typeof schema.contentItems.$inferInsert> = {},
  ) => ({
    type: 'lesson' as const,
    format: 'video' as const,
    slug,
    title: { ru: title },
    sectionId: visible!.id,
    ...pub,
    ...extra,
  });
  const items = await db
    .insert(schema.contentItems)
    .values([
      lesson('kahf-2', '02) КахIф сурат'), // палочка латинской I
      lesson('kahf-1', '01) Кахӏф сурат'), // настоящая палочка
      lesson('yolka', 'Ёлочные игрушки — нельзя?'),
      lesson('arab', 'Урок', { title: { ru: 'Урок', ar: 'سورة الكهف' } }),
      lesson('percent', 'Скидка 100% и знак _'),
      lesson('draft', 'КахIф черновик', {
        status: 'draft',
        verifiedBy: null,
        verifiedAt: null,
        publishedAt: null,
      }),
      lesson('hidden', 'КахIф скрытый', { sectionId: hidden!.id }),
      lesson('book', 'Тафсир', {
        description: { ru: 'Толкование суры Пещера' },
        bookChapter: 'Глава о пещере',
      }),
    ])
    .returning({ id: schema.contentItems.id, slug: schema.contentItems.slug });
  const [col] = await db
    .insert(schema.collections)
    .values({
      kind: 'playlist',
      slug: 'kahf',
      title: { ru: 'КахIф сурат' },
      sectionId: visible!.id,
      status: 'published',
    })
    .returning({ id: schema.collections.id });
  await db.insert(schema.collectionItems).values(
    ['kahf-1', 'kahf-2'].map((slug, i) => ({
      collectionId: col!.id,
      contentItemId: items.find((x) => x.slug === slug)!.id,
      position: i + 1,
    })),
  );
});
afterAll(async () => stop?.());

const slugs = async (q: string) => (await lib.search(q)).items.map((i) => i.slug).sort();

describe('поиск', () => {
  it('палочку можно писать как I, l, 1 или ӏ — находит одно и то же', async () => {
    for (const q of ['КахIф', 'кахӏф', 'Кахlф', 'Ках1ф', 'КАХӀФ']) {
      expect(await slugs(q), q).toEqual(['kahf-1', 'kahf-2']);
    }
  });

  it('терпит пропущенную палочку и опечатку', async () => {
    expect(await slugs('кахф')).toEqual(['kahf-1', 'kahf-2']);
    expect(await slugs('сурта кахӏф')).toEqual(['kahf-1', 'kahf-2']);
  });

  it('ё и е не различаются; ищет по всем языкам, описанию и главе книги', async () => {
    expect(await slugs('елочные')).toEqual(['yolka']);
    expect(await slugs('الكهف')).toEqual(['arab']);
    expect(await slugs('пещера')).toEqual(['book']);
  });

  it('черновики и скрытые разделы не находятся', async () => {
    expect(await slugs('черновик')).toEqual([]);
    expect(await slugs('скрытый')).toEqual([]);
  });

  it('плейлист находится вместе с уроками', async () => {
    const r = await lib.search('кахӏф сурат');
    expect(r.collections.map((c) => c.slug)).toEqual(['kahf']);
    expect(r.collections[0]).toMatchObject({ itemCount: 2 });
  });

  it('% и _ — обычные символы, а не шаблон', async () => {
    expect(await slugs('100%')).toEqual(['percent']);
    expect(await slugs('%')).toEqual([]);
  });

  it('пустой и слишком короткий запрос ничего не ищет', async () => {
    expect(await lib.search('')).toEqual({ collections: [], items: [], total: 0 });
    expect(await lib.search('  к ')).toEqual({ collections: [], items: [], total: 0 });
  });

  it('постранично', async () => {
    const first = await lib.search('кахӏф', { page: 1, pageSize: 1 });
    const second = await lib.search('кахӏф', { page: 2, pageSize: 1 });
    expect(first.total).toBe(2);
    expect([first.items[0]!.slug, second.items[0]!.slug].sort()).toEqual(['kahf-1', 'kahf-2']);
  });

  it('много поисков сразу не занимают все соединения навсегда', async () => {
    // каждому поиску хватает одного соединения: в пуле теста их 4
    const results = await Promise.all(
      Array.from({ length: 24 }, () => lib.search('кахӏф сурат').then((r) => r.collections.length)),
    );
    expect(results).toEqual(Array(24).fill(1));
  }, 9_000);

  it('при одинаковых датах страницы не повторяют и не теряют уроки', async () => {
    const [teacher] = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const [section] = await db
      .select({ id: schema.sections.id })
      .from(schema.sections)
      .where(eq(schema.sections.key, 'playlists'));
    const at = new Date('2026-12-02');
    await db.insert(schema.contentItems).values(
      Array.from({ length: 60 }, (_, i) => ({
        type: 'lesson' as const,
        format: 'video' as const,
        slug: `same-${(i * 37) % 60}`,
        title: { ru: 'Одинаковое название' },
        sectionId: section!.id,
        status: 'published' as const,
        publishedAt: at,
        verifiedBy: teacher!.id,
        verifiedAt: at,
      })),
    );
    const seen: string[] = [];
    for (let page = 1; page <= 6; page++) {
      const r = await lib.search('одинаковое', { page, pageSize: 10 });
      seen.push(...r.items.map((i) => i.slug));
    }
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
  });
});
