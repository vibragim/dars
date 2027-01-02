import { describe, expect, it } from 'vitest';
import {
  fetchPlaylist,
  newestFirst,
  parseIsoDuration,
  parsePlaylistFeed,
  parsePlaylistId,
  RSS_LIMIT,
} from './youtube';

const PL = 'PLTESTtest123abcdefghijklmnopqrstu';

function feed(entries: Array<{ id: string; title: string; published?: string }>, title = 'Книга') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <link rel="self" href="http://www.youtube.com/feeds/videos.xml?playlist_id=${PL}"/>
 <id>yt:playlist:${PL}</id>
 <title>${title}</title>
 <author><name>Канал</name></author>
${entries
  .map(
    (e) => ` <entry>
  <id>yt:video:${e.id}</id>
  <yt:videoId>${e.id}</yt:videoId>
  <title>${e.title}</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=${e.id}"/>
  <published>${e.published ?? '2026-12-01T10:00:00+00:00'}</published>
  <media:group>
   <media:title>${e.title}</media:title>
   <media:description>Описание &amp; ссылки</media:description>
  </media:group>
 </entry>`,
  )
  .join('\n')}
</feed>`;
}

type Route = (
  url: URL,
) => { status: number; body: unknown; headers?: Record<string, string> } | undefined;

function fakeFetch(route: Route) {
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(`${url.hostname}${url.pathname}`);
    const r = route(url);
    if (!r) throw new TypeError('fetch failed');
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status, ...(r.headers ? { headers: r.headers } : {}) });
  }) as typeof fetch;
  return Object.assign(fn, { calls });
}

/** Лента из n роликов; dir — как идут даты по порядку плейлиста. */
const longFeed = (n: number, dir: 'old_first' | 'new_first') =>
  feed(
    Array.from({ length: n }, (_, i) => {
      const day = dir === 'old_first' ? i + 1 : n - i;
      return {
        id: `v${String(i).padStart(10, '0')}`,
        title: `Урок ${day}`,
        published: `2026-11-${String(day).padStart(2, '0')}T10:00:00+00:00`,
      };
    }),
  );

const video = (id: string, title: string, position: number, privacy = 'public') => ({
  snippet: { title, description: `О уроке ${position}`, position },
  contentDetails: { videoId: id, videoPublishedAt: '2026-12-0' + (position + 1) + 'T10:00:00Z' },
  status: { privacyStatus: privacy },
});

describe('parsePlaylistId', () => {
  it('принимает id и ссылки YouTube', () => {
    expect(parsePlaylistId('PLTESTtest123')).toBe('PLTESTtest123');
    expect(parsePlaylistId(` https://www.youtube.com/playlist?list=${PL} `)).toBe(PL);
    expect(parsePlaylistId(`https://youtube.com/watch?v=abcdefghijk&list=${PL}&index=3`)).toBe(PL);
    expect(parsePlaylistId(`https://m.youtube.com/playlist?list=${PL}`)).toBe(PL);
    expect(parsePlaylistId(`https://youtu.be/abcdefghijk?list=${PL}`)).toBe(PL);
  });

  it('отклоняет чужие сайты, служебные списки и мусор', () => {
    expect(parsePlaylistId(`https://evil.example/playlist?list=${PL}`)).toBeNull();
    expect(parsePlaylistId('https://www.youtube.com/watch?v=abcdefghijk')).toBeNull();
    expect(parsePlaylistId('WL')).toBeNull();
    expect(parsePlaylistId('LL')).toBeNull();
    expect(parsePlaylistId('RDabcdefghijk')).toBeNull();
    expect(parsePlaylistId('UUchannelUploads')).toBeNull();
    expect(parsePlaylistId('PL<script>')).toBeNull();
    expect(parsePlaylistId('')).toBeNull();
    expect(parsePlaylistId('http://[bad')).toBeNull();
  });
});

describe('parseIsoDuration', () => {
  it('переводит длительность в секунды', () => {
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723);
    expect(parseIsoDuration('PT45S')).toBe(45);
    expect(parseIsoDuration('PT16M59S')).toBe(1019);
    expect(parseIsoDuration('P1DT1H')).toBe(90000);
    expect(parseIsoDuration('P0D')).toBe(0);
    expect(parseIsoDuration('PT')).toBeNull();
    expect(parseIsoDuration('1:02')).toBeNull();
    expect(parseIsoDuration(undefined)).toBeNull();
  });
});

describe('parsePlaylistFeed', () => {
  it('достаёт название плейлиста и ролики, раскодирует сущности', () => {
    const r = parsePlaylistFeed(
      feed([
        { id: 'aaaaaaaaaaa', title: '03) КахIф &amp; сурат' },
        { id: 'bad', title: 'битый id' },
        { id: 'bbbbbbbbbbb', title: '&#1050;&#x430;' },
      ]),
    );
    expect(r.title).toBe('Книга');
    expect(r.videos.map((v) => [v.videoId, v.title])).toEqual([
      ['aaaaaaaaaaa', '03) КахIф & сурат'],
      ['bbbbbbbbbbb', 'Ка'],
    ]);
    expect(r.videos[0]!.description).toBe('Описание & ссылки');
    expect(r.videos[0]!.publishedAt?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    // лента идёт в порядке плейлиста: позиция — номер записи в ленте
    expect(r.videos.map((v) => v.position)).toEqual([0, 2]);
    expect(r.entries).toBe(3);
  });
});

describe('newestFirst', () => {
  const at = (...days: number[]) =>
    days.map((d, i) => ({
      videoId: `v${i}`,
      title: '',
      description: '',
      position: i,
      durationSec: null,
      publishedAt: new Date(Date.UTC(2026, 0, d)),
    }));
  it('по датам выхода в порядке плейлиста', () => {
    expect(newestFirst(at(5, 4, 3, 1))).toBe(true);
    expect(newestFirst(at(1, 2, 3, 2))).toBe(false);
    expect(newestFirst([])).toBe(false);
  });
});

describe('fetchPlaylist', () => {
  it('без ключа читает RSS', async () => {
    const f = fakeFetch((u) =>
      u.hostname === 'www.youtube.com' && u.searchParams.get('playlist_id') === PL
        ? { status: 200, body: feed([{ id: 'aaaaaaaaaaa', title: 'Урок 1' }]) }
        : undefined,
    );
    const r = await fetchPlaylist(PL, { fetch: f });
    expect(r).toMatchObject({
      ok: true,
      via: 'rss',
      complete: false,
      tailHidden: false,
      title: 'Книга',
    });
    expect(r.ok && r.videos).toHaveLength(1);
    expect(r.ok && 'apiError' in r).toBe(false);
  });

  it('RSS отдаёт только первые 15 роликов плейлиста: новые в конце длинного плейлиста не видны', async () => {
    const oldFirst = fakeFetch(() => ({ status: 200, body: longFeed(RSS_LIMIT, 'old_first') }));
    expect(await fetchPlaylist(PL, { fetch: oldFirst })).toMatchObject({
      ok: true,
      tailHidden: true,
    });
    // «новые сверху»: первые 15 — как раз самые новые
    const newFirst = fakeFetch(() => ({ status: 200, body: longFeed(RSS_LIMIT, 'new_first') }));
    expect(await fetchPlaylist(PL, { fetch: newFirst })).toMatchObject({
      ok: true,
      tailHidden: false,
    });
    // короткий плейлист виден в ленте целиком
    const short = fakeFetch(() => ({ status: 200, body: longFeed(RSS_LIMIT - 1, 'old_first') }));
    expect(await fetchPlaylist(PL, { fetch: short })).toMatchObject({
      ok: true,
      tailHidden: false,
    });
  });

  it('с ключом читает весь плейлист постранично, пропускает закрытые и предстоящие', async () => {
    const f = fakeFetch((u) => {
      expect(u.searchParams.get('key')).toBe('k');
      if (u.pathname.endsWith('/playlists'))
        return { status: 200, body: { items: [{ snippet: { title: 'Книга API' } }] } };
      if (u.pathname.endsWith('/playlistItems'))
        return u.searchParams.get('pageToken') === 'p2'
          ? {
              status: 200,
              body: {
                items: [video('ccccccccccc', 'Урок 3', 2), video('ddddddddddd', 'Урок 4', 3)],
              },
            }
          : {
              status: 200,
              body: {
                nextPageToken: 'p2',
                items: [
                  video('aaaaaaaaaaa', 'Урок 1', 0),
                  video('bbbbbbbbbbb', 'Private video', 1, 'private'),
                ],
              },
            };
      if (u.pathname.endsWith('/videos')) {
        const ids = u.searchParams.get('id')!.split(',');
        expect(ids).toEqual(['aaaaaaaaaaa', 'ccccccccccc', 'ddddddddddd']);
        return {
          status: 200,
          body: {
            items: [
              {
                id: 'aaaaaaaaaaa',
                contentDetails: { duration: 'PT10M' },
                snippet: { liveBroadcastContent: 'none' },
              },
              {
                id: 'ccccccccccc',
                contentDetails: { duration: 'PT1H' },
                snippet: { liveBroadcastContent: 'none' },
              },
              {
                id: 'ddddddddddd',
                contentDetails: { duration: 'P0D' },
                snippet: { liveBroadcastContent: 'upcoming' },
              },
            ],
          },
        };
      }
      return undefined;
    });
    const r = await fetchPlaylist(PL, { fetch: f, apiKey: 'k' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ via: 'api', complete: true, tailHidden: false, title: 'Книга API' });
    expect(r.videos.map((v) => [v.videoId, v.position, v.durationSec])).toEqual([
      ['aaaaaaaaaaa', 0, 600],
      ['ccccccccccc', 2, 3600],
    ]);
    expect(f.calls.some((c) => c.includes('feeds'))).toBe(false);
  });

  it('для синхронизации экономит квоту: без названия и без подробностей об известных роликах', async () => {
    const f = fakeFetch((u) => {
      if (u.pathname.endsWith('/playlists')) throw new Error('название не нужно');
      if (u.pathname.endsWith('/playlistItems'))
        return {
          status: 200,
          body: { items: [video('aaaaaaaaaaa', 'Урок 1', 0), video('bbbbbbbbbbb', 'Урок 2', 1)] },
        };
      if (u.pathname.endsWith('/videos')) {
        expect(u.searchParams.get('id')).toBe('bbbbbbbbbbb'); // только новый ролик
        return {
          status: 200,
          body: {
            items: [{ id: 'bbbbbbbbbbb', contentDetails: { duration: 'PT5M' }, snippet: {} }],
          },
        };
      }
      return undefined;
    });
    const r = await fetchPlaylist(PL, {
      fetch: f,
      apiKey: 'k',
      withTitle: false,
      known: async () => new Set(['aaaaaaaaaaa']),
    });
    expect(r).toMatchObject({ ok: true, via: 'api', title: null });
    expect(r.ok && r.videos.map((v) => [v.videoId, v.durationSec])).toEqual([
      ['aaaaaaaaaaa', null],
      ['bbbbbbbbbbb', 300],
    ]);
    expect(f.calls.filter((c) => c.endsWith('/videos'))).toHaveLength(1);

    // всё известно — запрос подробностей не нужен вовсе
    const g = fakeFetch((u) =>
      u.pathname.endsWith('/playlistItems')
        ? { status: 200, body: { items: [video('aaaaaaaaaaa', 'Урок 1', 0)] } }
        : undefined,
    );
    await fetchPlaylist(PL, {
      fetch: g,
      apiKey: 'k',
      withTitle: false,
      known: async () => new Set(['aaaaaaaaaaa']),
    });
    expect(g.calls).toEqual(['www.googleapis.com/youtube/v3/playlistItems']);

    // без запроса названия «плейлист не найден» видно по ответу playlistItems
    const missing = fakeFetch(() => ({
      status: 404,
      body: { error: { code: 404, errors: [{ reason: 'playlistNotFound' }] } },
    }));
    expect(await fetchPlaylist(PL, { fetch: missing, apiKey: 'k', withTitle: false })).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('кончилась квота — берёт RSS; если и RSS недоступен, сообщает про квоту', async () => {
    const quota = {
      status: 403,
      body: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } },
    };
    const withRss = fakeFetch((u) =>
      u.hostname === 'www.googleapis.com'
        ? quota
        : { status: 200, body: feed([{ id: 'aaaaaaaaaaa', title: 'Урок 1' }]) },
    );
    // причина сбоя API не теряется: лектору нужно сказать, что ключ не сработал
    expect(await fetchPlaylist(PL, { fetch: withRss, apiKey: 'k' })).toMatchObject({
      ok: true,
      via: 'rss',
      apiError: 'quota',
    });

    const noRss = fakeFetch((u) => (u.hostname === 'www.googleapis.com' ? quota : undefined));
    expect(await fetchPlaylist(PL, { fetch: noRss, apiKey: 'k' })).toEqual({
      ok: false,
      error: 'quota',
    });
  });

  it('различает «плейлист не найден», неверный ключ и недоступность', async () => {
    const empty = fakeFetch(() => ({ status: 200, body: { items: [] } }));
    expect(await fetchPlaylist(PL, { fetch: empty, apiKey: 'k' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(empty.calls.some((c) => c.includes('feeds'))).toBe(false);

    const badKey = fakeFetch((u) =>
      u.hostname === 'www.googleapis.com'
        ? { status: 400, body: { error: { code: 400, errors: [{ reason: 'badRequest' }] } } }
        : { status: 500, body: 'oops' },
    );
    expect(await fetchPlaylist(PL, { fetch: badKey, apiKey: 'k' })).toEqual({
      ok: false,
      error: 'bad_key',
    });

    const down = fakeFetch(() => undefined);
    expect(await fetchPlaylist(PL, { fetch: down })).toEqual({ ok: false, error: 'unavailable' });

    const rss404 = fakeFetch(() => ({ status: 404, body: '' }));
    expect(await fetchPlaylist(PL, { fetch: rss404 })).toEqual({ ok: false, error: 'not_found' });

    const html = fakeFetch(() => ({ status: 200, body: '<html>consent</html>' }));
    expect(await fetchPlaylist(PL, { fetch: html })).toEqual({
      ok: false,
      error: 'invalid_response',
    });

    expect(await fetchPlaylist('bad id', { fetch: down })).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('не читает слишком большой ответ, даже если заголовок занижает размер', async () => {
    const huge = fakeFetch(() => ({
      status: 200,
      body: `<feed>${'x'.repeat(6 * 1024 * 1024)}</feed>`,
    }));
    expect(await fetchPlaylist(PL, { fetch: huge })).toEqual({ ok: false, error: 'unavailable' });
    const lying = fakeFetch(() => ({
      status: 200,
      body: `<feed>${'x'.repeat(6 * 1024 * 1024)}</feed>`,
      headers: { 'content-length': '100' },
    }));
    expect(await fetchPlaylist(PL, { fetch: lying })).toEqual({ ok: false, error: 'unavailable' });
  });

  it('сломанная постраничная выдача не читается по кругу', async () => {
    const loop = fakeFetch((u) =>
      u.pathname.endsWith('/playlistItems')
        ? {
            status: 200,
            body: { nextPageToken: 'same', items: [video('aaaaaaaaaaa', 'Урок 1', 0)] },
          }
        : undefined,
    );
    expect(await fetchPlaylist(PL, { fetch: loop, apiKey: 'k', withTitle: false })).toEqual({
      ok: false,
      error: 'invalid_response',
    });
    expect(loop.calls.filter((c) => c.endsWith('/playlistItems'))).toHaveLength(2);
  });

  it('пустые страницы с каждый раз новым токеном читаются не дольше, чем нужно для лимита', async () => {
    let page = 0;
    const empty = fakeFetch((u) => {
      if (!u.pathname.endsWith('/playlistItems')) return undefined;
      page += 1;
      // предохранитель самого теста: без ограничения в коде цикл был бы бесконечным
      if (page > 50) return { status: 500, body: {} };
      return { status: 200, body: { nextPageToken: `t${page}`, items: [] } };
    });
    const r = await fetchPlaylist(PL, {
      fetch: empty,
      apiKey: 'k',
      withTitle: false,
      maxVideos: 120,
    });
    expect(r).toMatchObject({ ok: true, via: 'api', complete: false });
    // 120 роликов — 3 полные страницы по 50; читаем не больше 2 × 3 + 1
    expect(empty.calls.filter((c) => c.endsWith('/playlistItems'))).toHaveLength(7);
  });

  it('плейлист больше лимита: получено начало, конец «старые сверху» не виден', async () => {
    let page = 0;
    const big = fakeFetch((u) => {
      if (!u.pathname.endsWith('/playlistItems')) return undefined;
      page += 1;
      return {
        status: 200,
        body: {
          nextPageToken: `p${page + 1}`,
          items: [video(`a${String(page).padStart(10, '0')}`, `Урок ${page}`, page - 1)],
        },
      };
    });
    const r = await fetchPlaylist(PL, {
      fetch: big,
      apiKey: 'k',
      withTitle: false,
      maxVideos: 3,
      known: async (ids) => new Set(ids),
    });
    expect(r).toMatchObject({ ok: true, via: 'api', complete: false, tailHidden: true });
    expect(r.ok && r.videos).toHaveLength(3);
  });
});
