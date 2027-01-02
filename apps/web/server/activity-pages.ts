import 'server-only';
import { pickText } from '@it/shared';
import { z } from 'zod';
import type { PickedPlace } from '@/components/studio/place-picker';
import { formatLocale } from '@/i18n/messages';
import { zoneName } from '@/lib/zone-time';
import { placeKey, teamPlaces, type PlaceRef, type TeamPlace } from './places';
import { db } from './services';
import { getSite, getTextContext } from './site-config';

/** Урок или плейлист в кабинете: для формы — название на языке кабинета. */
export async function pickedPlace(place: TeamPlace | null): Promise<PickedPlace | null> {
  if (!place) return null;
  const ctx = await getTextContext();
  return {
    kind: place.kind,
    id: place.id,
    title: pickText(place.title, ctx.locale, ctx.main),
    // урок в корзине остаётся местом опроса, но слушатели его не видят
    ...(place.trashed ? { trashed: true } : {}),
  };
}

const Id = z.uuid();
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

/**
 * «Создать опрос (тест) к уроку» со страницы урока или плейлиста: ?lesson=… или
 * ?playlist=…. Чужой или пропавший id — просто без места.
 */
export async function placeFromQuery(params: {
  lesson?: string | string[];
  playlist?: string | string[];
}): Promise<TeamPlace | null> {
  const lesson = Id.safeParse(one(params.lesson));
  const playlist = Id.safeParse(one(params.playlist));
  const ref: PlaceRef | null = lesson.success
    ? { kind: 'lesson', id: lesson.data }
    : playlist.success
      ? { kind: 'playlist', id: playlist.data }
      : null;
  if (!ref) return null;
  return (await teamPlaces(db(), [ref])).get(placeKey(ref)) ?? null;
}

/** Куда вернуться из мастера: к уроку или плейлисту, откуда пришли, иначе — к «Добавить». */
export function studioPlaceHref(place: Pick<TeamPlace, 'kind' | 'id'>): string {
  return place.kind === 'lesson' ? `/studio/l/${place.id}` : `/studio/playlists/${place.id}`;
}

/** Сегодня и самый поздний срок опроса — по времени сайта; пояс — словами для подсказки. */
export async function siteDays(maxDays: number, now = new Date()) {
  const [site, ctx] = await Promise.all([getSite(), getTextContext()]);
  const zone = site['site.time_zone'];
  const day = (offset: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
      new Date(now.getTime() + offset * 86_400_000),
    );
  return {
    zone,
    zoneLabel: zoneName(zone, formatLocale(ctx.locale), now),
    today: day(0),
    lastDate: day(maxDays),
  };
}
