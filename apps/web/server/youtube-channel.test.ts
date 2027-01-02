import { describe, expect, it } from 'vitest';
import { fakeFetch } from '../test/fake-fetch';
import { fetchChannelPlaylists, parseChannel } from './youtube-channel';

const ID = `UC${'a'.repeat(22)}`;

describe('parseChannel', () => {
  it.each([
    ['https://www.youtube.com/@my-school', { forHandle: '@my-school' }],
    ['youtube.com/@my.school/playlists', { forHandle: '@my.school' }],
    ['@школа', { forHandle: '@школа' }],
    ['https://youtube.com/@%D1%88%D0%BA%D0%BE%D0%BB%D0%B0', { forHandle: '@школа' }],
    [`https://m.youtube.com/channel/${ID}?si=1`, { id: ID }],
    [`https://studio.youtube.com/channel/${ID}/videos`, { id: ID }],
    [ID, { id: ID }],
    ['https://youtube.com/user/school1', { forUsername: 'school1' }],
  ])('%s', (input, ref) => expect(parseChannel(input)).toEqual(ref));

  it.each([
    '',
    'школа',
    'https://evil.example/@name',
    'https://youtu.be/abc',
    'youtube.com/%E0%A4%A',
  ])('не канал: %s', (input) => expect(parseChannel(input)).toBeNull());
});

describe('плейлисты канала', () => {
  const list = (id: string, over: object = {}) => ({
    id,
    snippet: { title: `П ${id}` },
    contentDetails: { itemCount: 3 },
    status: { privacyStatus: 'public' },
    ...over,
  });

  it('все страницы, без закрытых и пустых', async () => {
    const f = fakeFetch((url) => {
      if (url.pathname.endsWith('/channels')) {
        expect(url.searchParams.get('forHandle')).toBe('@school');
        return { status: 200, body: { items: [{ id: ID, snippet: { title: 'Школа' } }] } };
      }
      expect(url.searchParams.get('channelId')).toBe(ID);
      return url.searchParams.get('pageToken')
        ? { status: 200, body: { items: [list('PL3')] } }
        : {
            status: 200,
            body: {
              nextPageToken: 'n',
              items: [
                list('PL1'),
                list('PL0', { contentDetails: { itemCount: 0 } }),
                list('PL2', { status: { privacyStatus: 'private' } }),
              ],
            },
          };
    });
    const r = await fetchChannelPlaylists('@school', { fetch: f, apiKey: 'k' });
    expect(r).toMatchObject({ ok: true, title: 'Школа' });
    expect(r.ok && r.playlists.map((p) => p.id)).toEqual(['PL1', 'PL3']);
  });

  it('канала нет, ключ не подошёл, сеть недоступна', async () => {
    const run = (reply: { status: number; body: unknown } | undefined) =>
      fetchChannelPlaylists('@school', { fetch: fakeFetch(() => reply), apiKey: 'k' });
    expect(await run({ status: 200, body: {} })).toEqual({ ok: false, error: 'channel_not_found' });
    expect(await run({ status: 400, body: {} })).toEqual({ ok: false, error: 'bad_key' });
    expect(await run(undefined)).toEqual({ ok: false, error: 'unavailable' });
  });
});
