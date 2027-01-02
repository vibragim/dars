import { and, desc, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { schema, type Database } from '@it/db';
import type { LocalizedText } from '@it/shared';
import { isUuid } from './ids';
import { visibleCollection, visibleItem } from './visibility';

const { contentItems, collections } = schema;

/**
 * Где ещё виден опрос или тест, кроме «Новостей»: урок или плейлист (любая
 * подборка: плейлист, аудиосерия, курс). ADR 0019.
 */
export type PlaceKind = 'lesson' | 'playlist';
export type PlaceRef = { kind: PlaceKind; id: string };
export type Place = PlaceRef & { slug: string; title: LocalizedText };
/**
 * Для команды: и черновик урока, с пометкой, видит ли его слушатель. trashed —
 * урок или плейлист в корзине: опрос к нему остаётся привязан (вернут из
 * корзины — снова будет виден), но новый к нему не привязать.
 */
export type TeamPlace = Place & { published: boolean; trashed: boolean };

type Reader = Pick<Database, 'select'>;

export const placeKey = (ref: PlaceRef) => `${ref.kind}:${ref.id.toLowerCase()}`;

/** Ссылка на место из строки таблицы опроса или теста. */
export function placeOf(row: {
  contentItemId: string | null;
  collectionId: string | null;
}): PlaceRef | null {
  if (row.contentItemId) return { kind: 'lesson', id: row.contentItemId };
  if (row.collectionId) return { kind: 'playlist', id: row.collectionId };
  return null;
}

/** Столбцы опроса или теста для места. */
export const placeColumns = (ref: PlaceRef | null) => ({
  contentItemId: ref?.kind === 'lesson' ? ref.id : null,
  collectionId: ref?.kind === 'playlist' ? ref.id : null,
});

const lessonColumns = {
  id: contentItems.id,
  slug: contentItems.slug,
  title: contentItems.title,
  published: sql<boolean>`${contentItems.status} = 'published'`,
  trashed: sql<boolean>`${contentItems.deletedAt} IS NOT NULL`,
};
const playlistColumns = {
  id: collections.id,
  slug: collections.slug,
  title: collections.title,
  published: sql<boolean>`${collections.status} = 'published'`,
  trashed: sql<boolean>`${collections.deletedAt} IS NOT NULL`,
};

async function lookup(
  db: Reader,
  refs: readonly PlaceRef[],
  opts: { onlyPublished: boolean; withTrash?: boolean },
) {
  const ids = (kind: PlaceKind) => [
    ...new Set(refs.flatMap((r) => (r.kind === kind && isUuid(r.id) ? [r.id.toLowerCase()] : []))),
  ];
  const lessons = ids('lesson');
  const playlists = ids('playlist');
  const lessonWhere: SQL[] = [inArray(contentItems.id, lessons)];
  const playlistWhere: SQL[] = [inArray(collections.id, playlists)];
  if (!opts.withTrash) {
    lessonWhere.push(isNull(contentItems.deletedAt));
    playlistWhere.push(isNull(collections.deletedAt));
  }
  if (opts.onlyPublished) {
    // и не в скрытом разделе: ссылка туда вела бы на «не найдено»
    lessonWhere.push(visibleItem!);
    playlistWhere.push(visibleCollection!);
  }
  const [a, b] = await Promise.all([
    lessons.length > 0
      ? db
          .select(lessonColumns)
          .from(contentItems)
          .where(and(...lessonWhere))
      : [],
    playlists.length > 0
      ? db
          .select(playlistColumns)
          .from(collections)
          .where(and(...playlistWhere))
      : [],
  ]);
  const out = new Map<string, TeamPlace>();
  for (const r of a) out.set(placeKey({ kind: 'lesson', id: r.id }), { kind: 'lesson', ...r });
  for (const r of b) out.set(placeKey({ kind: 'playlist', id: r.id }), { kind: 'playlist', ...r });
  return out;
}

/** Места, которые видит слушатель: те же правила, что у самих страниц (visibility.ts). */
export async function publicPlaces(
  db: Reader,
  refs: readonly PlaceRef[],
): Promise<Map<string, Place>> {
  const found = await lookup(db, refs, { onlyPublished: true });
  return new Map(
    [...found].map(([k, p]) => [k, { kind: p.kind, id: p.id, slug: p.slug, title: p.title }]),
  );
}

/**
 * Места для команды: и черновики. withTrash — и из корзины (с пометкой): так
 * форма правки не теряет урок, который убрали в корзину.
 */
export const teamPlaces = (
  db: Reader,
  refs: readonly PlaceRef[],
  opts: { withTrash?: boolean } = {},
) => lookup(db, refs, { onlyPublished: false, ...opts });

/** Место, к которому можно привязать: существует и не в корзине. */
export async function placeExists(db: Reader, ref: PlaceRef): Promise<boolean> {
  return (await lookup(db, [ref], { onlyPublished: false })).has(placeKey(ref));
}

/** То же место: урок или плейлист, id без учёта регистра. */
export const samePlace = (a: PlaceRef | null, b: PlaceRef | null): boolean =>
  a !== null && b !== null && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();

/** % и _ в LIKE — буквально. */
const likeEscape = (raw: string) => raw.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Поиск урока или плейлиста по словам названия — для мастера опроса и теста.
 * Плейлисты первыми: к ним привязывают чаще, и их меньше.
 */
export async function searchPlaces(db: Reader, query: string, limit = 8): Promise<TeamPlace[]> {
  // нулевой символ база не принимает
  const words = query.replaceAll('\0', ' ').slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 6);
  if (words.length === 0) return [];
  const match = (column: typeof contentItems.searchText | typeof collections.searchText) =>
    words.map((w) => sql`${column} LIKE '%' || search_normalize(${likeEscape(w)}) || '%'`);
  const [playlists, lessons] = await Promise.all([
    db
      .select(playlistColumns)
      .from(collections)
      .where(and(isNull(collections.deletedAt), ...match(collections.searchText)))
      .orderBy(desc(collections.updatedAt))
      .limit(limit),
    db
      .select(lessonColumns)
      .from(contentItems)
      .where(and(isNull(contentItems.deletedAt), ...match(contentItems.searchText)))
      .orderBy(desc(contentItems.updatedAt))
      .limit(limit),
  ]);
  return [
    ...playlists.map((p) => ({ kind: 'playlist' as const, ...p })),
    ...lessons.map((l) => ({ kind: 'lesson' as const, ...l })),
  ].slice(0, limit);
}
