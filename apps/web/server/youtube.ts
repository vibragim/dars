/**
 * Чтение плейлиста YouTube для автосинхронизации.
 *
 * Основной путь — YouTube Data API v3 (ключ YOUTUBE_API_KEY): весь плейлист,
 * длительность роликов, расход квоты — около 1 единицы на 50 роликов.
 * Запасной путь — RSS-лента плейлиста без ключа: первые 15 роликов в порядке
 * плейлиста и без длительности. Если API недоступен (нет ключа, квота, сеть),
 * берём RSS. В плейлисте, где новые ролики добавляются в конец, RSS новых
 * роликов не видит (tailHidden) — об этом сообщаем лектору.
 *
 * Модуль не обращается к БД и не пишет в журнал: только сеть и разбор ответа.
 */

import { fetchLimited } from './fetch-limited';

export type PlaylistVideo = {
  videoId: string;
  title: string;
  description: string;
  /** Когда ролик вышел на YouTube. */
  publishedAt: Date | null;
  /** Позиция в плейлисте (с нуля). */
  position: number | null;
  durationSec: number | null;
};

export type PlaylistError = 'not_found' | 'quota' | 'bad_key' | 'unavailable' | 'invalid_response';

export type PlaylistResult =
  | {
      ok: true;
      via: 'api' | 'rss';
      title: string | null;
      videos: PlaylistVideo[];
      /** true — получен весь плейлист (API); false — только его начало (RSS, очень большой плейлист). */
      complete: boolean;
      /**
       * Получено только начало плейлиста, а новые ролики в нём добавляются в
       * конец: новые серии не видны (RSS без ключа, плейлист больше лимита).
       */
      tailHidden: boolean;
      /** API не сработал, это ответ RSS; причина — чтобы сообщить лектору. */
      apiError?: PlaylistError;
    }
  | { ok: false; error: PlaylistError };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
/** Сколько роликов отдаёт RSS-лента плейлиста YouTube (первые по порядку плейлиста). */
export const RSS_LIMIT = 15;
const YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

/**
 * id плейлиста из ссылки или из самого id. Служебные списки («Смотреть позже»,
 * «Понравившиеся», автоматические миксы) не подходят: они не принадлежат каналу.
 */
export function parsePlaylistId(input: string): string | null {
  const value = input.trim();
  let id: string | null = value;
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!YT_HOSTS.has(url.hostname.toLowerCase())) return null;
    id = url.searchParams.get('list');
  }
  if (!id || !PLAYLIST_ID.test(id)) return null;
  if (id === 'WL' || id === 'LL' || id.startsWith('RD') || id.startsWith('UU')) return null;
  return id;
}

/** ISO 8601 длительность YouTube (PT1H2M3S, P1DT2H) → секунды. */
export function parseIsoDuration(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!m || value === 'P' || value.endsWith('T')) return null;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number];
  return d * 86400 + h * 3600 + min * 60 + s;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeXml(m[1]!.trim()) : null;
}

function date(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Atom-лента плейлиста YouTube → ролики (в порядке плейлиста). Ничего не
 * исполняет, только ищет теги. entries — сколько записей было в ленте.
 */
export function parsePlaylistFeed(xml: string): {
  title: string | null;
  videos: PlaylistVideo[];
  entries: number;
} {
  const head = xml.split('<entry')[0] ?? '';
  const videos: PlaylistVideo[] = [];
  let entries = 0;
  for (const [, entry] of xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)) {
    const position = entries;
    entries += 1;
    const videoId = tag(entry!, 'yt:videoId');
    if (!videoId || !VIDEO_ID.test(videoId)) continue;
    videos.push({
      videoId,
      title: tag(entry!, 'title') ?? '',
      description: tag(entry!, 'media:description') ?? '',
      publishedAt: date(tag(entry!, 'published')),
      position,
      durationSec: null,
    });
  }
  return { title: tag(head, 'title'), videos, entries };
}

/**
 * Плейлист идёт «новые сверху»: даты выхода по порядку плейлиста в основном
 * убывают. Нужен, чтобы понять, видны ли новые ролики, когда получено только
 * начало плейлиста.
 */
export function newestFirst(videos: readonly PlaylistVideo[]): boolean {
  const times = videos.flatMap((v) => (v.publishedAt ? [v.publishedAt.getTime()] : []));
  let up = 0;
  let down = 0;
  for (let i = 1; i < times.length; i++) {
    if (times[i]! > times[i - 1]!) up += 1;
    else if (times[i]! < times[i - 1]!) down += 1;
  }
  return down > up;
}

type Fetch = typeof fetch;
type Options = {
  fetch: Fetch;
  apiKey?: string | undefined;
  timeoutMs?: number;
  maxVideos?: number;
  /** Запрашивать название плейлиста (нужно для проверки в кабинете, не для синхронизации). */
  withTitle?: boolean;
  /**
   * Какие ролики уже есть на сайте: для них не запрашиваем подробности
   * (длительность), это экономит квоту API — обычно новых роликов нет вовсе.
   */
  known?: (videoIds: string[]) => Promise<ReadonlySet<string>>;
};

async function get(url: string, opts: Options): Promise<{ status: number; body: string }> {
  // status 0 — ответа нет (сеть, тайм-аут, слишком большой ответ)
  return fetchLimited(opts.fetch, url, {
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxBytes: MAX_RESPONSE_BYTES,
    accept: 'application/json, application/atom+xml, text/xml',
  });
}

type ApiError = { error?: { code?: number; errors?: Array<{ reason?: string }> } };

/** Ошибка YouTube Data API → причина (общая для плейлистов и роликов). */
export function apiError(status: number, body: string): PlaylistError {
  let reason = '';
  try {
    reason = (JSON.parse(body) as ApiError).error?.errors?.[0]?.reason ?? '';
  } catch {
    /* не JSON — решаем по статусу */
  }
  if (status === 404 || reason === 'playlistNotFound') return 'not_found';
  if (
    reason === 'quotaExceeded' ||
    reason === 'dailyLimitExceeded' ||
    reason === 'rateLimitExceeded'
  )
    return 'quota';
  if (status === 400 || reason === 'keyInvalid' || reason === 'accessNotConfigured')
    return 'bad_key';
  return 'unavailable';
}

type ApiItem = {
  snippet?: { title?: string; description?: string; position?: number };
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
  status?: { privacyStatus?: string };
};
type ApiVideo = {
  id?: string;
  contentDetails?: { duration?: string };
  snippet?: { liveBroadcastContent?: string };
};

const API = 'https://www.googleapis.com/youtube/v3';

async function viaApi(playlistId: string, key: string, opts: Options): Promise<PlaylistResult> {
  const max = opts.maxVideos ?? 1000;
  const q = (params: Record<string, string>) => new URLSearchParams({ ...params, key }).toString();

  let title: string | null = null;
  if (opts.withTitle !== false) {
    const info = await get(`${API}/playlists?${q({ part: 'snippet', id: playlistId })}`, opts);
    if (info.status === 0) return { ok: false, error: 'unavailable' };
    if (info.status !== 200) return { ok: false, error: apiError(info.status, info.body) };
    try {
      const parsed = JSON.parse(info.body) as { items?: Array<{ snippet?: { title?: string } }> };
      if (!parsed.items?.length) return { ok: false, error: 'not_found' };
      title = parsed.items[0]?.snippet?.title ?? null;
    } catch {
      return { ok: false, error: 'invalid_response' };
    }
  }

  const items: ApiItem[] = [];
  const seenTokens = new Set<string>();
  // Страниц — вдвое больше, чем нужно для лимита при полных страницах по 50: неполная
  // страница не обрывает чтение, а сломанная выдача (пустые страницы, каждый раз с
  // новым токеном) не читается бесконечно и не тратит квоту.
  const maxPages = 2 * Math.ceil(max / 50) + 1;
  let pages = 0;
  let pageToken = '';
  do {
    pages += 1;
    const page = await get(
      `${API}/playlistItems?${q({
        part: 'snippet,contentDetails,status',
        playlistId,
        maxResults: '50',
        ...(pageToken ? { pageToken } : {}),
      })}`,
      opts,
    );
    if (page.status === 0) return { ok: false, error: 'unavailable' };
    if (page.status !== 200) return { ok: false, error: apiError(page.status, page.body) };
    try {
      const parsed = JSON.parse(page.body) as { items?: ApiItem[]; nextPageToken?: string };
      items.push(...(parsed.items ?? []));
      pageToken = parsed.nextPageToken ?? '';
    } catch {
      return { ok: false, error: 'invalid_response' };
    }
    // тот же токен ещё раз — ответ сломан, иначе читали бы по кругу
    if (pageToken && seenTokens.has(pageToken)) return { ok: false, error: 'invalid_response' };
    seenTokens.add(pageToken);
  } while (pageToken && items.length < max && pages < maxPages);

  // Закрытые и удалённые ролики в плейлисте остаются строками без данных — пропускаем.
  const visible = items
    .filter((i) => i.status?.privacyStatus === 'public' || i.status?.privacyStatus === 'unlisted')
    .filter((i) => VIDEO_ID.test(i.contentDetails?.videoId ?? ''))
    .slice(0, max);

  // Длительность и признак «ещё не вышел» (премьера, запланированный эфир) —
  // только для роликов, которых на сайте ещё нет.
  const allIds = visible.map((v) => v.contentDetails!.videoId!);
  const known = opts.known ? await opts.known(allIds) : new Set<string>();
  const fresh = allIds.filter((id) => !known.has(id));
  const details = new Map<string, ApiVideo>();
  for (let i = 0; i < fresh.length; i += 50) {
    const ids = fresh.slice(i, i + 50);
    const page = await get(
      `${API}/videos?${q({ part: 'contentDetails,snippet', id: ids.join(','), maxResults: '50' })}`,
      opts,
    );
    if (page.status === 0) return { ok: false, error: 'unavailable' };
    if (page.status !== 200) return { ok: false, error: apiError(page.status, page.body) };
    try {
      for (const v of (JSON.parse(page.body) as { items?: ApiVideo[] }).items ?? [])
        if (v.id) details.set(v.id, v);
    } catch {
      return { ok: false, error: 'invalid_response' };
    }
  }

  const videos: PlaylistVideo[] = [];
  for (const item of visible) {
    const videoId = item.contentDetails!.videoId!;
    const detail = details.get(videoId);
    if (!known.has(videoId)) {
      if (!detail) continue; // ролик удалён между запросами
      const live = detail.snippet?.liveBroadcastContent;
      if (live === 'upcoming' || live === 'live') continue; // появится после эфира
    }
    videos.push({
      videoId,
      title: item.snippet?.title ?? '',
      description: item.snippet?.description ?? '',
      publishedAt: date(item.contentDetails?.videoPublishedAt),
      position: item.snippet?.position ?? null,
      durationSec: parseIsoDuration(detail?.contentDetails?.duration),
    });
  }
  const complete = !pageToken; // страницы кончились — плейлист прочитан целиком
  return {
    ok: true,
    via: 'api',
    title,
    videos,
    complete,
    tailHidden: !complete && !newestFirst(videos),
  };
}

async function viaRss(playlistId: string, opts: Options): Promise<PlaylistResult> {
  const r = await get(
    `https://www.youtube.com/feeds/videos.xml?${new URLSearchParams({ playlist_id: playlistId })}`,
    opts,
  );
  if (r.status === 0) return { ok: false, error: 'unavailable' };
  if (r.status === 404) return { ok: false, error: 'not_found' };
  if (r.status !== 200) return { ok: false, error: 'unavailable' };
  if (!/<feed[\s>]/.test(r.body)) return { ok: false, error: 'invalid_response' };
  const { title, videos, entries } = parsePlaylistFeed(r.body);
  return {
    ok: true,
    via: 'rss',
    title,
    videos,
    complete: false,
    // лента отдаёт только первые 15 роликов плейлиста: если он длиннее и новые
    // ролики в нём внизу, новых серий в ленте нет
    tailHidden: entries >= RSS_LIMIT && !newestFirst(videos),
  };
}

/**
 * Ролики плейлиста. С ключом — через API, при сбое API (кроме «плейлист не
 * найден») — через RSS. Без ключа — сразу RSS.
 */
export async function fetchPlaylist(playlistId: string, opts: Options): Promise<PlaylistResult> {
  if (!PLAYLIST_ID.test(playlistId)) return { ok: false, error: 'not_found' };
  if (opts.apiKey) {
    const api = await viaApi(playlistId, opts.apiKey, opts);
    if (api.ok || api.error === 'not_found') return api;
    const rss = await viaRss(playlistId, opts);
    // если и RSS не помог, важнее причина сбоя API (например, «кончилась квота»)
    return rss.ok ? { ...rss, apiError: api.error } : api;
  }
  return viaRss(playlistId, opts);
}
