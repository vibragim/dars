import { fetchLimited } from './fetch-limited';
import { apiError, type PlaylistError } from './youtube';

/** Плейлисты канала YouTube — для мастера подключения. Нужен ключ API: в RSS их нет. */

export type ChannelPlaylist = { id: string; title: string; count: number };
export type ChannelResult =
  | { ok: true; title: string; playlists: ChannelPlaylist[] }
  | { ok: false; error: 'bad_channel' | 'channel_not_found' | Exclude<PlaylistError, 'not_found'> };

type ChannelRef = { forHandle: string } | { id: string } | { forUsername: string };

const HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  // адрес из «Творческой студии»
  'studio.youtube.com',
]);
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
/** Имя канала бывает и кириллицей, поэтому буквы и цифры любые. */
const HANDLE = /^@[\p{L}\p{M}\p{N}_.·-]{3,60}$/u;
const API = 'https://www.googleapis.com/youtube/v3';
const MAX_PAGES = 10;

/** Канал из ссылки, @имени или id. */
export function parseChannel(input: string): ChannelRef | null {
  const value = input.trim();
  if (HANDLE.test(value)) return { forHandle: value };
  if (CHANNEL_ID.test(value)) return { id: value };
  let url: URL;
  let parts: string[];
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (!HOSTS.has(url.hostname.toLowerCase())) return null;
  const [first = '', second = ''] = parts;
  if (HANDLE.test(first)) return { forHandle: first };
  if (first === 'channel' && CHANNEL_ID.test(second)) return { id: second };
  if (first === 'user' && /^[A-Za-z0-9]{1,40}$/.test(second)) return { forUsername: second };
  return null;
}

export async function fetchChannelPlaylists(
  input: string,
  opts: { fetch: typeof fetch; apiKey: string },
): Promise<ChannelResult> {
  const ref = parseChannel(input);
  if (!ref) return { ok: false, error: 'bad_channel' };

  async function call<T>(
    path: string,
    params: Record<string, string>,
  ): Promise<{ ok: true; data: T } | Extract<ChannelResult, { ok: false }>> {
    const r = await fetchLimited(
      opts.fetch,
      `${API}/${path}?${new URLSearchParams({ ...params, key: opts.apiKey })}`,
      { timeoutMs: 10_000, accept: 'application/json' },
    );
    if (r.status === 0) return { ok: false, error: 'unavailable' };
    if (r.status !== 200) {
      const error = apiError(r.status, r.body);
      return { ok: false, error: error === 'not_found' ? 'channel_not_found' : error };
    }
    try {
      return { ok: true, data: JSON.parse(r.body) as T };
    } catch {
      return { ok: false, error: 'invalid_response' };
    }
  }

  const channel = await call<{ items?: Array<{ id?: string; snippet?: { title?: string } }> }>(
    'channels',
    { part: 'snippet', ...ref },
  );
  if (!channel.ok) return channel;
  const found = channel.data.items?.[0];
  if (!found?.id) return { ok: false, error: 'channel_not_found' };

  const playlists = new Map<string, ChannelPlaylist>();
  let pageToken = '';
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = await call<{
      items?: Array<{
        id?: string;
        snippet?: { title?: string };
        contentDetails?: { itemCount?: number };
        status?: { privacyStatus?: string };
      }>;
      nextPageToken?: string;
    }>('playlists', {
      part: 'snippet,contentDetails,status',
      channelId: found.id,
      maxResults: '50',
      ...(pageToken ? { pageToken } : {}),
    });
    if (!r.ok) return r;
    for (const p of r.data.items ?? []) {
      if (!p.id || p.status?.privacyStatus !== 'public') continue;
      const count = p.contentDetails?.itemCount ?? 0;
      if (count > 0) playlists.set(p.id, { id: p.id, title: p.snippet?.title ?? '', count });
    }
    pageToken = r.data.nextPageToken ?? '';
    if (!pageToken) break;
  }
  return { ok: true, title: found.snippet?.title ?? '', playlists: [...playlists.values()] };
}
