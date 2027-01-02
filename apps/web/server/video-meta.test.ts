import { describe, expect, it } from 'vitest';
import { fakeFetch, type FakeReply } from '../test/fake-fetch';
import { parseVideoLink, refKey, type VideoRef } from './video-links';
import { resolveVideos } from './video-meta';

const ref = (link: string): VideoRef => {
  const r = parseVideoLink(link);
  if (!r.ok) throw new Error(link);
  return r.ref;
};
const yt = (id: string) => ref(`https://youtu.be/${id}`);
const RT = '0123456789abcdef0123456789abcdef';

function apiVideo(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    snippet: {
      title: `Урок ${id}`,
      description: 'Описание урока',
      publishedAt: '2025-03-01T10:00:00Z',
      liveBroadcastContent: 'none',
      ...((over.snippet as object) ?? {}),
    },
    contentDetails: { duration: 'PT12M5S', ...((over.contentDetails as object) ?? {}) },
    status: {
      uploadStatus: 'processed',
      privacyStatus: 'public',
      embeddable: true,
      ...((over.status as object) ?? {}),
    },
  };
}

/** API YouTube: videos.list отдаёт ролики из списка known (по id). */
function youtubeApi(known: Record<string, ReturnType<typeof apiVideo>>) {
  return (url: URL): FakeReply | undefined => {
    if (url.hostname !== 'www.googleapis.com') return undefined;
    const ids = (url.searchParams.get('id') ?? '').split(',');
    return { status: 200, body: { items: ids.flatMap((id) => (known[id] ? [known[id]] : [])) } };
  };
}

describe('YouTube с ключом API', () => {
  it('название, описание, длительность и дата; 50 роликов за один запрос', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `vid${String(i).padStart(8, '0')}`);
    const fetch = fakeFetch(youtubeApi(Object.fromEntries(ids.map((id) => [id, apiVideo(id)]))));
    const r = await resolveVideos(ids.map(yt), { fetch, youtubeApiKey: 'key' });
    expect(fetch.calls).toHaveLength(2);
    expect(fetch.calls[0]!.pathname).toBe('/youtube/v3/videos');
    expect(fetch.calls[0]!.searchParams.get('part')).toBe('snippet,contentDetails,status');
    expect(r.youtube).toEqual({ via: 'api', apiError: null });
    expect(r.results.get(`youtube:${ids[0]}`)).toEqual({
      ok: true,
      meta: {
        title: `Урок ${ids[0]}`,
        description: 'Описание урока',
        durationSec: 725,
        publishedAt: new Date('2025-03-01T10:00:00Z'),
        thumbnailUrl: null,
        partial: false,
        blockedInRu: false,
      },
    });
  });

  it('удалённый, закрытый, без встраивания, эфир — понятные причины', async () => {
    const fetch = fakeFetch(
      youtubeApi({
        rejected001: apiVideo('rejected001', { status: { uploadStatus: 'rejected' } }),
        private0001: apiVideo('private0001', { status: { privacyStatus: 'private' } }),
        noembed0001: apiVideo('noembed0001', { status: { embeddable: false } }),
        live0000001: apiVideo('live0000001', { snippet: { liveBroadcastContent: 'live' } }),
        upcoming001: apiVideo('upcoming001', { snippet: { liveBroadcastContent: 'upcoming' } }),
      }),
    );
    const r = await resolveVideos(
      [
        'missing0001',
        'rejected001',
        'private0001',
        'noembed0001',
        'live0000001',
        'upcoming001',
      ].map(yt),
      { fetch, youtubeApiKey: 'key' },
    );
    const error = (id: string) => r.results.get(`youtube:${id}`);
    expect(error('missing0001')).toEqual({ ok: false, error: 'not_found' });
    expect(error('rejected001')).toEqual({ ok: false, error: 'not_found' });
    expect(error('private0001')).toEqual({ ok: false, error: 'private' });
    expect(error('noembed0001')).toEqual({ ok: false, error: 'no_embed' });
    expect(error('live0000001')).toEqual({ ok: false, error: 'live' });
    expect(error('upcoming001')).toEqual({ ok: false, error: 'live' });
  });

  it('ролик закрыт для России — предупреждение, но добавить можно', async () => {
    const fetch = fakeFetch(
      youtubeApi({
        blocked0001: apiVideo('blocked0001', {
          contentDetails: { regionRestriction: { blocked: ['DE', 'RU'] } },
        }),
        allowed0001: apiVideo('allowed0001', {
          contentDetails: { regionRestriction: { allowed: ['US'] } },
        }),
        allowedRu01: apiVideo('allowedRu01', {
          contentDetails: { regionRestriction: { allowed: ['KZ', 'RU'] } },
        }),
      }),
    );
    const r = await resolveVideos(['blocked0001', 'allowed0001', 'allowedRu01'].map(yt), {
      fetch,
      youtubeApiKey: 'key',
    });
    const blocked = (id: string) => {
      const x = r.results.get(`youtube:${id}`);
      return x?.ok ? x.meta.blockedInRu : null;
    };
    expect([blocked('blocked0001'), blocked('allowed0001'), blocked('allowedRu01')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('ключ не сработал — данные из oEmbed, причина сохраняется', async () => {
    const fetch = fakeFetch((url) => {
      if (url.hostname === 'www.googleapis.com') {
        return {
          status: 403,
          body: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } },
        };
      }
      if (url.pathname === '/oembed') return { status: 200, body: { title: 'Из oEmbed' } };
      return undefined;
    });
    const r = await resolveVideos([yt('abcdefghijk')], { fetch, youtubeApiKey: 'key' });
    expect(r.youtube).toEqual({ via: 'oembed', apiError: 'quota' });
    expect(r.results.get('youtube:abcdefghijk')).toMatchObject({
      ok: true,
      meta: { title: 'Из oEmbed', partial: true, durationSec: null, publishedAt: null },
    });
  });
});

describe('YouTube без ключа (oEmbed)', () => {
  it('только название; адрес запроса собран из id, а не из вставленной ссылки', async () => {
    const fetch = fakeFetch((url) =>
      url.hostname === 'www.youtube.com' && url.pathname === '/oembed'
        ? { status: 200, body: { title: '  Урок 5. Тафсир  ', author_name: 'Канал' } }
        : undefined,
    );
    const r = await resolveVideos([ref('https://youtu.be/abcdefghijk?si=evil&x=<y>')], { fetch });
    expect(fetch.calls[0]!.searchParams.get('url')).toBe(
      'https://www.youtube.com/watch?v=abcdefghijk',
    );
    expect(r.youtube).toEqual({ via: 'oembed', apiError: null });
    expect(r.results.get('youtube:abcdefghijk')).toEqual({
      ok: true,
      meta: {
        title: 'Урок 5. Тафсир',
        description: '',
        durationSec: null,
        publishedAt: null,
        thumbnailUrl: null,
        partial: true,
        blockedInRu: false,
      },
    });
  });

  it('401 и 403 — закрыт или запрещено встраивание, 404 и 400 — не найден, сбой — недоступен', async () => {
    const statuses: Record<string, number> = {
      closed00001: 401,
      forbidden01: 403,
      missing0001: 404,
      badrequest1: 400,
      broken00001: 500,
    };
    const fetch = fakeFetch((url) => {
      const id = new URL(url.searchParams.get('url')!).searchParams.get('v')!;
      if (id === 'network0001') return undefined;
      if (id === 'notjson0001') return { status: 200, body: '<html>' };
      return { status: statuses[id]!, body: 'Unauthorized' };
    });
    const ids = [...Object.keys(statuses), 'network0001', 'notjson0001'];
    const r = await resolveVideos(ids.map(yt), { fetch });
    expect(ids.map((id) => r.results.get(`youtube:${id}`))).toEqual([
      { ok: false, error: 'private' },
      { ok: false, error: 'private' },
      { ok: false, error: 'not_found' },
      { ok: false, error: 'not_found' },
      { ok: false, error: 'unavailable' },
      { ok: false, error: 'unavailable' },
      { ok: false, error: 'unavailable' },
    ]);
  });

  it('не больше 4 запросов одновременно', async () => {
    const fetch = fakeFetch(() => ({ status: 200, body: { title: 'x' }, delayMs: 5 }));
    const ids = Array.from({ length: 12 }, (_, i) => `par${String(i).padStart(8, '0')}`);
    await resolveVideos(ids.map(yt), { fetch });
    expect(fetch.calls).toHaveLength(12);
    expect(fetch.maxInFlight).toBeLessThanOrEqual(4);
    expect(fetch.maxInFlight).toBeGreaterThan(1);
  });
});

describe('Rutube', () => {
  const video = {
    id: RT,
    title: 'Урок 2. Сира',
    description: 'Про сиру',
    duration: 1395,
    thumbnail_url: 'https://pic.rutubelist.ru/video/2f/ab/2fab.jpg',
    created_ts: '2024-05-01T10:00:00',
    publication_ts: '2024-05-02T12:30:00',
    is_deleted: false,
    is_hidden: false,
  };

  it('данные ролика; время без часового пояса считается московским', async () => {
    const fetch = fakeFetch((url) =>
      url.hostname === 'rutube.ru' && url.pathname === `/api/video/${RT}/`
        ? { status: 200, body: video }
        : undefined,
    );
    const r = await resolveVideos([ref(`https://rutube.ru/video/${RT}/`)], { fetch });
    expect(fetch.calls[0]!.searchParams.get('format')).toBe('json');
    expect(r.youtube).toBeNull();
    expect(r.results.get(`rutube:${RT}`)).toEqual({
      ok: true,
      meta: {
        title: 'Урок 2. Сира',
        description: 'Про сиру',
        durationSec: 1395,
        publishedAt: new Date('2024-05-02T09:30:00Z'),
        thumbnailUrl: 'https://pic.rutubelist.ru/video/2f/ab/2fab.jpg',
        partial: false,
        blockedInRu: false,
      },
    });
  });

  it('закрытый ролик запрашивается с ключом', async () => {
    const fetch = fakeFetch((url) =>
      url.searchParams.get('p') === 'KEY1'
        ? { status: 200, body: video }
        : { status: 403, body: {} },
    );
    const r = await resolveVideos([ref(`https://rutube.ru/video/private/${RT}/?p=KEY1`)], {
      fetch,
    });
    expect(r.results.get(`rutube:${RT}`)).toMatchObject({ ok: true });
  });
});

describe('Rutube: разбор ответов', () => {
  const cases: Array<[string, FakeReply, unknown]> = [
    ['404', { status: 404, body: { detail: 'Not found.' } }, { ok: false, error: 'not_found' }],
    [
      'удалён',
      { status: 200, body: { id: RT, title: 'x', is_deleted: true } },
      { ok: false, error: 'not_found' },
    ],
    ['403', { status: 403, body: {} }, { ok: false, error: 'private' }],
    ['401', { status: 401, body: {} }, { ok: false, error: 'private' }],
    ['502', { status: 502, body: 'Bad gateway' }, { ok: false, error: 'unavailable' }],
    ['не JSON', { status: 200, body: 'not json' }, { ok: false, error: 'unavailable' }],
    [
      'без названия',
      { status: 200, body: { id: RT, title: '  ' } },
      { ok: false, error: 'unavailable' },
    ],
  ];
  it.each(cases)('%s', async (_name, reply, want) => {
    const fetch = fakeFetch(() => reply);
    const r = await resolveVideos([ref(`https://rutube.ru/video/${RT}/`)], { fetch });
    expect(r.results.get(`rutube:${RT}`)).toEqual(want);
  });

  it('обложка с чужого адреса, по http или с другим портом отбрасывается', async () => {
    for (const thumbnail of [
      'http://pic.rutubelist.ru/a.jpg',
      'https://pic.rutubelist.ru:8443/a.jpg',
      'https://pic.rutubelist.ru.evil.example/a.jpg',
    ]) {
      const fetch = fakeFetch(() => ({
        status: 200,
        body: { id: RT, title: 'x', thumbnail_url: thumbnail },
      }));
      const r = await resolveVideos([ref(`https://rutube.ru/video/${RT}/`)], { fetch });
      expect(r.results.get(`rutube:${RT}`), thumbnail).toMatchObject({
        ok: true,
        meta: { thumbnailUrl: null },
      });
    }
  });
});

describe('VK Видео (страница встраивания)', () => {
  const page = (params: object) =>
    `<!DOCTYPE html><html><head><title>VK</title></head><body><div id="video_player"></div>
<script type="text/javascript">
var playerParams = ${JSON.stringify(params)};
var opts = {};
</script></body></html>`;
  const params = {
    type: 'video',
    params: [
      {
        vid: 456239017,
        oid: -1234567,
        md_title: 'Урок 3 &quot;Тафсир&quot; &amp; разбор',
        md_author: 'Канал',
        duration: 3600,
        jpg: 'https://sun9-1.userapi.com/impg/abc.jpg?size=800x450',
        date: 1735725600,
        description: 'Первая строка<br>вторая &lt;b&gt;',
      },
    ],
  };
  const vkRef = ref('https://vkvideo.ru/video-1234567_456239017');

  it('страница переехала на vk.ru — идём за ней, но только внутри VK', async () => {
    const fetch = fakeFetch((url) => {
      if (url.hostname === 'vkvideo.ru') {
        return {
          status: 302,
          body: '',
          headers: { location: `https://vk.ru/video_ext.php${url.search}` },
        };
      }
      if (url.hostname === 'vk.ru') {
        return { status: 200, body: page(params), headers: { 'content-type': 'text/html' } };
      }
      return undefined;
    });
    const r = await resolveVideos([vkRef], { fetch });
    expect(r.results.get(refKey(vkRef))).toMatchObject({ ok: true, meta: { durationSec: 3600 } });

    const away = fakeFetch((url) =>
      url.hostname === 'vkvideo.ru'
        ? { status: 302, body: '', headers: { location: 'https://evil.example/video_ext.php' } }
        : { status: 200, body: page(params), headers: { 'content-type': 'text/html' } },
    );
    const r2 = await resolveVideos([vkRef], { fetch: away });
    expect(r2.results.get(refKey(vkRef))).toEqual({ ok: false, error: 'unavailable' });
    expect(away.calls.map((u) => u.hostname)).toEqual(['vkvideo.ru']);
  });

  it('название, описание, длительность, дата и обложка из playerParams', async () => {
    const fetch = fakeFetch((url) =>
      url.hostname === 'vkvideo.ru' && url.pathname === '/video_ext.php'
        ? {
            status: 200,
            body: page(params),
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }
        : undefined,
    );
    const r = await resolveVideos([vkRef], { fetch });
    expect(fetch.calls[0]!.searchParams.get('oid')).toBe('-1234567');
    expect(fetch.calls[0]!.searchParams.get('id')).toBe('456239017');
    expect(r.results.get(refKey(vkRef))).toEqual({
      ok: true,
      meta: {
        title: 'Урок 3 "Тафсир" & разбор',
        description: 'Первая строка\nвторая <b>',
        durationSec: 3600,
        publishedAt: new Date(1735725600 * 1000),
        thumbnailUrl: 'https://sun9-1.userapi.com/impg/abc.jpg?size=800x450',
        partial: false,
        blockedInRu: false,
      },
    });
  });

  it('ключ hash из кода встраивания передаётся VK', async () => {
    const fetch = fakeFetch(() => ({ status: 200, body: page(params) }));
    await resolveVideos([ref('https://vk.com/video_ext.php?oid=-1&id=2&hash=abc123')], { fetch });
    expect(fetch.calls[0]!.searchParams.get('hash')).toBe('abc123');
  });

  it('страница в windows-1251 читается без «кракозябр»', async () => {
    const html = page({ params: [{ md_title: 'Урок', duration: 60 }] });
    const bytes = Uint8Array.from(
      [...html].map((ch) => {
        const code = ch.charCodeAt(0);
        if (code < 128) return code;
        // кириллица в windows-1251: А–я = 0xC0–0xFF
        return code >= 0x410 && code <= 0x44f ? code - 0x410 + 0xc0 : 0x3f;
      }),
    );
    const fetch = fakeFetch(() => ({
      status: 200,
      body: bytes,
      headers: { 'content-type': 'text/html; charset=windows-1251' },
    }));
    const r = await resolveVideos([vkRef], { fetch });
    expect(r.results.get(refKey(vkRef))).toMatchObject({ ok: true, meta: { title: 'Урок' } });
  });

  it('VK сообщил об ошибке — ролик не найден', async () => {
    const fetch = fakeFetch(() => ({
      status: 200,
      body: '<html><body><div id="video_ext_msg">Видеозапись была удалена.</div></body></html>',
    }));
    const r = await resolveVideos([vkRef], { fetch });
    expect(r.results.get(refKey(vkRef))).toEqual({ ok: false, error: 'not_found' });
  });

  it('данных нет (VK показал проверку или поменял страницу) — неполные данные без названия', async () => {
    const fetch = fakeFetch(() => ({ status: 200, body: '<html><body>Загрузка…</body></html>' }));
    const r = await resolveVideos([vkRef], { fetch });
    expect(r.results.get(refKey(vkRef))).toEqual({
      ok: true,
      meta: {
        title: null,
        description: '',
        durationSec: null,
        publishedAt: null,
        thumbnailUrl: null,
        partial: true,
        blockedInRu: false,
      },
    });
  });

  it('сломанный JSON, чужая обложка, сеть недоступна', async () => {
    const broken = fakeFetch(() => ({
      status: 200,
      body: '<script>\nvar playerParams = {"params":[{"md_title":"x",};\n</script>',
    }));
    expect(
      (await resolveVideos([vkRef], { fetch: broken })).results.get(refKey(vkRef)),
    ).toMatchObject({
      ok: true,
      meta: { title: null, partial: true },
    });

    const evil = fakeFetch(() => ({
      status: 200,
      body: page({ params: [{ md_title: 'x', jpg: 'https://evil.example/a.jpg' }] }),
    }));
    expect(
      (await resolveVideos([vkRef], { fetch: evil })).results.get(refKey(vkRef)),
    ).toMatchObject({
      ok: true,
      meta: { thumbnailUrl: null },
    });

    const down = fakeFetch(() => undefined);
    expect((await resolveVideos([vkRef], { fetch: down })).results.get(refKey(vkRef))).toEqual({
      ok: false,
      error: 'unavailable',
    });
  });

  it('слишком большая страница не читается целиком', async () => {
    const fetch = fakeFetch(() => ({ status: 200, body: 'x'.repeat(3 * 1024 * 1024) }));
    const r = await resolveVideos([vkRef], { fetch });
    expect(r.results.get(refKey(vkRef))).toEqual({ ok: false, error: 'unavailable' });
  });
});

it('одна ссылка дважды — один запрос', async () => {
  const fetch = fakeFetch(() => ({ status: 200, body: { title: 'x' } }));
  const r = await resolveVideos(
    [yt('abcdefghijk'), ref('https://www.youtube.com/watch?v=abcdefghijk')],
    {
      fetch,
    },
  );
  expect(fetch.calls).toHaveLength(1);
  expect(r.results.size).toBe(1);
});
