/**
 * Данные ролика по ссылке: название, описание, длительность, дата выхода и
 * обложка — для импорта по ссылкам и для плеера урока.
 *
 * - YouTube: Data API v3 (videos.list, 1 единица квоты на 50 роликов). Без ключа
 *   или при сбое ключа — oEmbed: только название, без даты и длительности.
 * - Rutube: открытый API rutube.ru/api/video/<id>/.
 * - VK Видео: открытого API для видео нет (video.get требует ключ пользователя
 *   с правом video, которое VK выдаёт по заявке). Данные берём со страницы
 *   встраивания video_ext.php — той же, что открывается в плеере у слушателя.
 *   Если VK не отдал данные, ролик всё равно можно добавить: без названия,
 *   с пометкой, что данные неполные.
 *
 * Модуль не обращается к БД: только сеть и разбор ответа.
 */

import { fetchLimited } from './fetch-limited';
import { refKey, type VideoRef } from './video-links';
import { apiError, parseIsoDuration, type PlaylistError } from './youtube';

export type VideoMeta = {
  /** null — площадка не отдала название (VK). */
  title: string | null;
  description: string;
  durationSec: number | null;
  /** Когда ролик вышел на площадке. */
  publishedAt: Date | null;
  /** Обложка на сервере площадки (проверенный адрес); показываем через свой сервер. */
  thumbnailUrl: string | null;
  /** Данные неполные: YouTube без ключа (нет даты и длительности), VK без названия. */
  partial: boolean;
  /** YouTube не показывает ролик в России (ограничение по региону). */
  blockedInRu: boolean;
};

export type MetaError = 'not_found' | 'private' | 'no_embed' | 'live' | 'unavailable';
export type MetaResult = { ok: true; meta: VideoMeta } | { ok: false; error: MetaError };

export type ResolveOptions = {
  fetch: typeof fetch;
  youtubeApiKey?: string | undefined;
  timeoutMs?: number;
  /** Сколько запросов к площадкам одновременно. */
  concurrency?: number;
};

export type Resolved = {
  /** По ключу ролика (refKey). */
  results: Map<string, MetaResult>;
  /** Как получены данные YouTube; null — ссылок YouTube не было. */
  youtube: { via: 'api' | 'oembed'; apiError: PlaylistError | null } | null;
};

const JSON_MAX_BYTES = 1024 * 1024;
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
const API = 'https://www.googleapis.com/youtube/v3';
/** Обложки VK лежат на серверах VK и Одноклассников. */
const VK_THUMB_HOSTS = ['userapi.com', 'vkuser.net', 'okcdn.ru', 'mycdn.me'];
/** Сайты VK, где может оказаться страница встраивания после перенаправления. */
const VK_PAGE_HOSTS = ['vkvideo.ru', 'vk.ru', 'vk.com'];

const meta = (over: Partial<VideoMeta> = {}): VideoMeta => ({
  title: null,
  description: '',
  durationSec: null,
  publishedAt: null,
  thumbnailUrl: null,
  partial: false,
  blockedInRu: false,
  ...over,
});
const failed = (error: MetaError): MetaResult => ({ ok: false, error });

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const seconds = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 1e7 ? value : null;

/** Адрес обложки — только https и только с серверов площадки. */
function safeUrl(value: unknown, allow: (host: string) => boolean): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return allow(url.hostname.toLowerCase()) ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Обложка Rutube или VK с проверкой адреса: при сохранении урока и ещё раз
 * в прокси обложек, перед обращением наружу.
 */
export function allowedThumbnail(platform: 'rutube' | 'vk', value: unknown): string | null {
  return safeUrl(value, (host) =>
    platform === 'rutube'
      ? host === 'pic.rutubelist.ru'
      : VK_THUMB_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)),
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeHtml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Описание VK приходит HTML: переносы строк оставляем, теги убираем. */
function htmlToText(html: string): string {
  return unescapeHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).trim();
}

// ——— YouTube ———

type ApiVideo = {
  id?: string;
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    liveBroadcastContent?: string;
  };
  contentDetails?: {
    duration?: string;
    regionRestriction?: { allowed?: string[]; blocked?: string[] };
  };
  status?: { uploadStatus?: string; privacyStatus?: string; embeddable?: boolean };
};

function fromApi(v: ApiVideo | undefined): MetaResult {
  // закрытые и удалённые ролики API просто не возвращает
  if (!v) return failed('not_found');
  const upload = v.status?.uploadStatus;
  if (upload === 'deleted' || upload === 'failed' || upload === 'rejected') {
    return failed('not_found');
  }
  if (upload === 'uploaded') return failed('unavailable'); // ещё обрабатывается
  if (v.status?.privacyStatus === 'private') return failed('private');
  if (v.status?.embeddable === false) return failed('no_embed');
  const live = v.snippet?.liveBroadcastContent;
  if (live === 'live' || live === 'upcoming') return failed('live');
  const title = v.snippet?.title?.trim();
  if (!title) return failed('unavailable');
  const region = v.contentDetails?.regionRestriction;
  return {
    ok: true,
    meta: meta({
      title,
      description: v.snippet?.description?.trim() ?? '',
      durationSec: parseIsoDuration(v.contentDetails?.duration),
      publishedAt: date(v.snippet?.publishedAt),
      blockedInRu: Boolean(
        region?.blocked?.includes('RU') || (region?.allowed && !region.allowed.includes('RU')),
      ),
    }),
  };
}

async function youtubeViaApi(
  ids: readonly string[],
  key: string,
  opts: ResolveOptions,
): Promise<Map<string, MetaResult> | { error: PlaylistError }> {
  const out = new Map<string, MetaResult>();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const q = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      id: batch.join(','),
      maxResults: '50',
      key,
    });
    const r = await fetchLimited(opts.fetch, `${API}/videos?${q}`, {
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxBytes: JSON_MAX_BYTES,
      accept: 'application/json',
    });
    if (r.status === 0) return { error: 'unavailable' };
    if (r.status !== 200) {
      const e = apiError(r.status, r.body);
      return { error: e === 'not_found' ? 'unavailable' : e };
    }
    let items: ApiVideo[];
    try {
      items = (JSON.parse(r.body) as { items?: ApiVideo[] }).items ?? [];
    } catch {
      return { error: 'invalid_response' };
    }
    const byId = new Map(items.flatMap((v) => (v.id ? [[v.id, v] as const] : [])));
    for (const id of batch) out.set(id, fromApi(byId.get(id)));
  }
  return out;
}

async function youtubeViaOembed(id: string, opts: ResolveOptions): Promise<MetaResult> {
  const q = new URLSearchParams({ url: `https://www.youtube.com/watch?v=${id}`, format: 'json' });
  const r = await fetchLimited(opts.fetch, `https://www.youtube.com/oembed?${q}`, {
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxBytes: JSON_MAX_BYTES,
    accept: 'application/json',
  });
  // 401 — ролик закрыт или автор запретил встраивание (oEmbed их не различает)
  if (r.status === 401 || r.status === 403) return failed('private');
  if (r.status === 404 || r.status === 400) return failed('not_found');
  if (r.status !== 200) return failed('unavailable');
  try {
    const title = (JSON.parse(r.body) as { title?: unknown }).title;
    if (typeof title !== 'string' || !title.trim()) return failed('unavailable');
    return { ok: true, meta: meta({ title: title.trim(), partial: true }) };
  } catch {
    return failed('unavailable');
  }
}

// ——— Rutube ———

/** Rutube отдаёт время без часового пояса — это московское время. */
function rutubeTime(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)) {
    return date(`${value}+03:00`);
  }
  return date(value);
}

async function rutube(
  ref: Extract<VideoRef, { platform: 'rutube' }>,
  opts: ResolveOptions,
): Promise<MetaResult> {
  const q = new URLSearchParams({ format: 'json' });
  if (ref.key) q.set('p', ref.key);
  const r = await fetchLimited(opts.fetch, `https://rutube.ru/api/video/${ref.id}/?${q}`, {
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxBytes: JSON_MAX_BYTES,
    accept: 'application/json',
  });
  if (r.status === 404) return failed('not_found');
  if (r.status === 401 || r.status === 403) return failed('private');
  if (r.status !== 200) return failed('unavailable');
  let v: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(r.body);
    if (typeof parsed !== 'object' || parsed === null) return failed('unavailable');
    v = parsed as Record<string, unknown>;
  } catch {
    return failed('unavailable');
  }
  if (v.is_deleted === true) return failed('not_found');
  const title = typeof v.title === 'string' ? v.title.trim() : '';
  if (!title) return failed('unavailable');
  return {
    ok: true,
    meta: meta({
      title,
      description: typeof v.description === 'string' ? v.description.trim() : '',
      durationSec: seconds(v.duration),
      publishedAt: rutubeTime(v.publication_ts) ?? rutubeTime(v.created_ts),
      thumbnailUrl: allowedThumbnail('rutube', v.thumbnail_url),
    }),
  };
}

// ——— VK Видео ———

async function vk(
  ref: Extract<VideoRef, { platform: 'vk' }>,
  opts: ResolveOptions,
): Promise<MetaResult> {
  const q = new URLSearchParams({ oid: ref.owner, id: ref.id });
  if (ref.hash) q.set('hash', ref.hash);
  const r = await fetchLimited(opts.fetch, `https://vkvideo.ru/video_ext.php?${q}`, {
    timeoutMs: opts.timeoutMs ?? 10_000,
    // VK переезжает на vk.ru: за перенаправлением идём, но только внутри VK
    redirectHosts: VK_PAGE_HOSTS,
    maxBytes: PAGE_MAX_BYTES,
    accept: 'text/html',
  });
  const unknown: MetaResult = { ok: true, meta: meta({ partial: true }) };
  if (r.status === 0 || r.status >= 500) return failed('unavailable');
  if (r.status === 404) return failed('not_found');
  // 403, 429 — VK показал проверку «не робот»: сам ролик может быть в порядке
  if (r.status !== 200) return unknown;
  // ролик удалён, закрыт или изъят — VK показывает сообщение вместо плеера
  if (/id=["']video_ext_msg["']|class=["'][^"']*video_layer_message/.test(r.body)) {
    return failed('not_found');
  }
  const m = /var\s+playerParams\s*=\s*(\{[\s\S]+?\})\s*;\s*\n/.exec(r.body);
  if (!m) return unknown;
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(m[1]!) as { params?: unknown[] };
    const first = parsed.params?.[0];
    if (typeof first !== 'object' || first === null) return unknown;
    data = first as Record<string, unknown>;
  } catch {
    return unknown;
  }
  const title = typeof data.md_title === 'string' ? unescapeHtml(data.md_title).trim() : '';
  return {
    ok: true,
    meta: meta({
      title: title || null,
      description: typeof data.description === 'string' ? htmlToText(data.description) : '',
      durationSec: seconds(data.duration),
      publishedAt:
        typeof data.date === 'number' && data.date > 0 && data.date < 1e11
          ? new Date(data.date * 1000)
          : null,
      thumbnailUrl: allowedThumbnail('vk', data.jpg),
      partial: !title,
    }),
  };
}

/**
 * Данные роликов. Один ролик по нескольким ссылкам запрашивается один раз.
 * YouTube с ключом — пачками по 50 через API, при сбое ключа — через oEmbed.
 */
export async function resolveVideos(
  refs: readonly VideoRef[],
  opts: ResolveOptions,
): Promise<Resolved> {
  const unique = new Map<string, VideoRef>();
  for (const ref of refs) if (!unique.has(refKey(ref))) unique.set(refKey(ref), ref);
  const all = [...unique.values()];
  const results = new Map<string, MetaResult>();

  const ytRefs = all.filter((r) => r.platform === 'youtube');
  let youtube: Resolved['youtube'] = null;
  let viaOembed: VideoRef[] = [];
  if (ytRefs.length > 0) {
    if (opts.youtubeApiKey) {
      const api = await youtubeViaApi(
        ytRefs.map((r) => r.id),
        opts.youtubeApiKey,
        opts,
      );
      if (api instanceof Map) {
        youtube = { via: 'api', apiError: null };
        for (const [id, result] of api) results.set(`youtube:${id}`, result);
      } else {
        youtube = { via: 'oembed', apiError: api.error };
        viaOembed = ytRefs;
      }
    } else {
      youtube = { via: 'oembed', apiError: null };
      viaOembed = ytRefs;
    }
  }

  const rest = [...viaOembed, ...all.filter((r) => r.platform !== 'youtube')];
  const done = await mapLimit(rest, opts.concurrency ?? 4, (ref) =>
    ref.platform === 'youtube'
      ? youtubeViaOembed(ref.id, opts)
      : ref.platform === 'rutube'
        ? rutube(ref, opts)
        : vk(ref, opts),
  );
  rest.forEach((ref, i) => results.set(refKey(ref), done[i]!));
  return { results, youtube };
}
