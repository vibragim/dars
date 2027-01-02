import { describe, expect, it } from 'vitest';
import {
  MAX_LINKS,
  embedSrc,
  externalIdOf,
  parseVideoLink,
  refKey,
  splitLinks,
  watchUrl,
  canonicalLink,
  type VideoRef,
} from './video-links';

const YT = 'dQw4w9WgXcQ';
const RT = '0123456789abcdef0123456789abcdef';

const ok = (input: string): VideoRef => {
  const r = parseVideoLink(input);
  if (!r.ok) throw new Error(`${input}: ${r.error}`);
  return r.ref;
};
const err = (input: string) => {
  const r = parseVideoLink(input);
  return r.ok ? `ok:${refKey(r.ref)}` : r.error;
};

describe('ссылки YouTube', () => {
  it('ролик: обычная, короткая, мобильная, эфир, встраивание, без https', () => {
    for (const input of [
      `https://www.youtube.com/watch?v=${YT}`,
      `https://www.youtube.com/watch?v=${YT}&t=754s&list=PLTESTtest123`,
      `https://youtube.com/watch?feature=share&v=${YT}`,
      `https://m.youtube.com/watch?v=${YT}`,
      `https://music.youtube.com/watch?v=${YT}`,
      `https://youtu.be/${YT}`,
      `https://youtu.be/${YT}?si=abc123&t=10`,
      `https://www.youtube.com/live/${YT}?si=x`,
      `https://www.youtube.com/embed/${YT}?start=5`,
      `https://www.youtube-nocookie.com/embed/${YT}`,
      `http://www.youtube.com/watch?v=${YT}`,
      `www.youtube.com/watch?v=${YT}`,
      `youtu.be/${YT}`,
      `  https://YouTube.com/watch?v=${YT}  `,
    ]) {
      expect(ok(input), input).toEqual({ platform: 'youtube', id: YT, short: false });
    }
  });

  it('Shorts отмечаются как короткое видео', () => {
    expect(ok(`https://www.youtube.com/shorts/${YT}?feature=share`)).toEqual({
      platform: 'youtube',
      id: YT,
      short: true,
    });
    expect(ok(`https://youtube.com/shorts/${YT}`).short).toBe(true);
  });

  it('плейлист, канал и неверный id — понятные ошибки', () => {
    expect(err('https://www.youtube.com/playlist?list=PLTESTtest123')).toBe('youtube_playlist');
    expect(err('https://www.youtube.com/embed/videoseries?list=PLTESTtest123')).toBe(
      'youtube_playlist',
    );
    for (const input of [
      'https://www.youtube.com/@somechannel',
      'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv',
      'https://www.youtube.com/c/name',
      'https://www.youtube.com/',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ1',
      'https://youtu.be/',
      'https://www.youtube.com/results?search_query=урок',
    ]) {
      expect(err(input), input).toBe('not_video');
    }
  });
});

describe('ссылки Rutube', () => {
  it('ролик, Shorts, встраивание и закрытый ролик с ключом', () => {
    expect(ok(`https://rutube.ru/video/${RT}/`)).toEqual({
      platform: 'rutube',
      id: RT,
      key: null,
      short: false,
    });
    expect(ok(`https://rutube.ru/video/${RT}/?r=wd&t=40`)).toMatchObject({ id: RT, key: null });
    expect(ok(`rutube.ru/play/embed/${RT}`)).toMatchObject({ id: RT, short: false });
    expect(ok(`https://rutube.ru/shorts/${RT}/`)).toMatchObject({ id: RT, short: true });
    expect(ok(`https://rutube.ru/live/video/${RT}/`)).toMatchObject({ id: RT });
    expect(ok(`https://rutube.ru/video/private/${RT}/?p=PRIVATE1`)).toEqual({
      platform: 'rutube',
      id: RT,
      key: 'PRIVATE1',
      short: false,
    });
    expect(ok(`https://rutube.ru/play/embed/${RT}/?p=abc_DEF-1`)).toMatchObject({
      key: 'abc_DEF-1',
    });
  });

  it('заглавные буквы в id приводятся к строчным, неверный ключ отбрасывается', () => {
    expect(ok(`https://rutube.ru/video/${RT.toUpperCase()}/`)).toMatchObject({ id: RT });
    expect(ok(`https://rutube.ru/video/private/${RT}/?p=<script>`)).toMatchObject({ key: null });
  });

  it('канал, плейлист и старые числовые ссылки — не ролик', () => {
    for (const input of [
      'https://rutube.ru/channel/24044809/',
      'https://rutube.ru/u/islam/',
      'https://rutube.ru/plst/123456/',
      'https://rutube.ru/play/embed/6722881',
      `https://rutube.ru/video/${RT.slice(1)}/`,
      'https://rutube.ru/',
    ]) {
      expect(err(input), input).toBe('not_video');
    }
  });
});

describe('ссылки VK Видео', () => {
  it('ролик на vk.com, vk.ru и vkvideo.ru, в том числе из ленты (?z=)', () => {
    const want = { platform: 'vk', owner: '-1234567', id: '456239017', hash: null, short: false };
    for (const input of [
      'https://vk.com/video-1234567_456239017',
      'https://vk.ru/video-1234567_456239017',
      'https://vkvideo.ru/video-1234567_456239017',
      'https://m.vk.com/video-1234567_456239017',
      'https://m.vkvideo.ru/video-1234567_456239017?list=ln-abc',
      'https://vk.com/videos-1234567?z=video-1234567_456239017%2Fpl_-1234567_-2',
      'https://vk.com/wall-1234567_100?z=video-1234567_456239017',
      'vkvideo.ru/video-1234567_456239017',
    ]) {
      expect(ok(input), input).toEqual(want);
    }
    expect(ok('https://vk.com/video12345_678')).toMatchObject({ owner: '12345', id: '678' });
    // нули в начале — тот же ролик: один ключ для поиска дублей
    expect(refKey(ok('https://vk.com/video-001234567_0456239017'))).toBe('vk:-1234567_456239017');
    expect(refKey(ok('https://vk.com/video_ext.php?oid=-0012&id=007'))).toBe('vk:-12_7');
  });

  it('клипы — короткое видео', () => {
    expect(ok('https://vk.com/clip-1234567_456239017')).toMatchObject({
      owner: '-1234567',
      id: '456239017',
      short: true,
    });
    expect(ok('https://vkvideo.ru/clip-1_2')).toMatchObject({ short: true });
  });

  it('код встраивания: адрес плеера и целиком <iframe> с ключом hash', () => {
    expect(
      ok('https://vkvideo.ru/video_ext.php?oid=-1234567&id=456239017&hash=0123456789abcdef'),
    ).toEqual({
      platform: 'vk',
      owner: '-1234567',
      id: '456239017',
      hash: '0123456789abcdef',
      short: false,
    });
    expect(
      ok(
        '<iframe src="https://vk.com/video_ext.php?oid=-1&amp;id=2&amp;hash=abc&amp;hd=2" width="853" height="480" allow="autoplay; encrypted-media; fullscreen; picture-in-picture;" frameborder="0" allowfullscreen></iframe>',
      ),
    ).toMatchObject({ owner: '-1', id: '2', hash: 'abc' });
    // ключ не из шестнадцатеричных символов — отбрасываем
    expect(ok('https://vk.com/video_ext.php?oid=-1&id=2&hash=%22onload')).toMatchObject({
      hash: null,
    });
  });

  it('страница, сообщество и обрезанная ссылка — не ролик', () => {
    for (const input of [
      'https://vk.com/somechannel',
      'https://vk.com/videos-1234567',
      'https://vk.com/video_ext.php?oid=-1',
      'https://vk.com/video-1234567',
      'https://vk.com/video-abc_1',
    ]) {
      expect(err(input), input).toBe('not_video');
    }
  });
});

describe('другие ссылки', () => {
  it('Telegram и Instagram — отдельные пояснения', () => {
    expect(err('https://t.me/somechannel/2994')).toBe('telegram');
    expect(err('t.me/s/somechannel')).toBe('telegram');
    expect(err('https://telegram.me/somechannel/1')).toBe('telegram');
    expect(err('https://www.instagram.com/reel/abc/')).toBe('instagram');
  });

  it('другие сайты не поддерживаются, текст — не ссылка', () => {
    expect(err('https://dzen.ru/video/watch/abc')).toBe('unsupported_site');
    expect(err('https://evil.example/watch?v=dQw4w9WgXcQ')).toBe('unsupported_site');
    expect(err('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBe('unsupported_site');
    expect(err(`https://user:pass@www.youtube.com/watch?v=${YT}`)).toBe('unsupported_site');
    expect(err('ftp://youtube.com/watch?v=dQw4w9WgXcQ')).toBe('not_link');
    expect(err('javascript:alert(1)')).toBe('not_link');
    expect(err('Урок 12. Тафсир')).toBe('not_link');
    expect(err('')).toBe('not_link');
    expect(err('x'.repeat(3000))).toBe('not_link');
  });
});

describe('адреса из разобранной ссылки', () => {
  const yt = ok(`https://youtu.be/${YT}`);
  const short = ok(`https://youtube.com/shorts/${YT}`);
  const rt = ok(`https://rutube.ru/video/${RT}/`);
  const rtPrivate = ok(`https://rutube.ru/video/private/${RT}/?p=KEY1`);
  const vk = ok('https://vk.com/video-1_2');
  const vkHash = ok('https://vk.com/video_ext.php?oid=-1&id=2&hash=abc');

  it('ключ для поиска дублей и id для БД', () => {
    expect(refKey(yt)).toBe(`youtube:${YT}`);
    expect(refKey(short)).toBe(`youtube:${YT}`);
    expect(refKey(rtPrivate)).toBe(`rutube:${RT}`);
    expect(refKey(vkHash)).toBe('vk:-1_2');
    expect(externalIdOf(vk)).toBe('-1_2');
    expect(externalIdOf(rt)).toBe(RT);
  });

  it('ссылка на ролик для кабинета', () => {
    expect(watchUrl(yt)).toBe(`https://www.youtube.com/watch?v=${YT}`);
    expect(watchUrl(short)).toBe(`https://www.youtube.com/shorts/${YT}`);
    expect(watchUrl(rt)).toBe(`https://rutube.ru/video/${RT}/`);
    expect(watchUrl(rtPrivate)).toBe(`https://rutube.ru/video/private/${RT}/?p=KEY1`);
    expect(watchUrl(vk)).toBe('https://vkvideo.ru/video-1_2');
    expect(watchUrl(ok('https://vk.com/clip-1_2'))).toBe('https://vkvideo.ru/clip-1_2');
    expect(watchUrl(ok(`https://rutube.ru/shorts/${RT}/`))).toBe(`https://rutube.ru/shorts/${RT}/`);
  });

  it('каноническая ссылка разбирается в тот же ролик: её кабинет шлёт на «Добавить»', () => {
    for (const input of [
      `https://youtu.be/${YT}`,
      `https://youtube.com/shorts/${YT}`,
      `https://rutube.ru/video/${RT}/`,
      `https://rutube.ru/video/private/${RT}/?p=KEY1`,
      `https://rutube.ru/shorts/${RT}/`,
      `https://rutube.ru/shorts/${RT}/?p=KEY1`,
      'https://vk.com/video-1_2',
      'https://vk.com/clip-1_2',
      'https://vk.com/video_ext.php?oid=-1&id=2&hash=abc',
    ]) {
      const ref = ok(input);
      expect(ok(canonicalLink(ref)), input).toEqual(ref);
    }
  });

  it('адрес встроенного плеера: только VK и Rutube', () => {
    expect(embedSrc(yt)).toBeNull();
    expect(embedSrc(rt)).toBe(`https://rutube.ru/play/embed/${RT}/`);
    expect(embedSrc(rtPrivate)).toBe(`https://rutube.ru/play/embed/${RT}/?p=KEY1`);
    expect(embedSrc(vk)).toBe('https://vkvideo.ru/video_ext.php?oid=-1&id=2');
    expect(embedSrc(vkHash)).toBe('https://vkvideo.ru/video_ext.php?oid=-1&id=2&hash=abc');
  });
});

describe('список ссылок из поля', () => {
  it('по строкам и через пробел, запятую, точку с запятой; пустые строки пропускаются', () => {
    expect(splitLinks(`youtu.be/a\n\n  youtu.be/b https://vk.com/c\r\n,rutube.ru/d ;  \n`)).toEqual(
      { ok: true, links: ['youtu.be/a', 'youtu.be/b', 'https://vk.com/c', 'rutube.ru/d'] },
    );
  });

  it('слова и знаки вокруг ссылок не мешают', () => {
    expect(
      splitLinks(
        [
          `Урок 1 — https://youtu.be/${YT}.`,
          `2) «youtu.be/${YT}», (vk.com/video-1_2)`,
          `<https://rutube.ru/video/${RT}/>!`,
        ].join('\n'),
      ),
    ).toEqual({
      ok: true,
      links: [
        `https://youtu.be/${YT}`,
        `youtu.be/${YT}`,
        'vk.com/video-1_2',
        `https://rutube.ru/video/${RT}/`,
      ],
    });
  });

  it('строка без ссылки — одна запись целиком, чтобы показать её ошибкой', () => {
    expect(splitLinks(`просто текст\nт.е. 1:  \nhttps://youtu.be/${YT}`)).toEqual({
      ok: true,
      links: ['просто текст', 'т.е. 1:', `https://youtu.be/${YT}`],
    });
  });

  it('код встраивания с пробелами внутри — одна ссылка', () => {
    const iframe = '<iframe src="https://vk.com/video_ext.php?oid=-1&id=2" width="853"></iframe>';
    expect(splitLinks(`${iframe}\nhttps://youtu.be/${YT}`)).toEqual({
      ok: true,
      links: [iframe, `https://youtu.be/${YT}`],
    });
  });

  it('пусто и слишком много: больше 50 ссылок или больше 100 строк', () => {
    expect(splitLinks(' \n ')).toEqual({ ok: false, error: 'empty' });
    const links = (n: number) => Array.from({ length: n }, (_, i) => `youtu.be/v${i}`);
    expect(splitLinks(links(MAX_LINKS + 1).join('\n'))).toEqual({ ok: false, error: 'too_many' });
    expect(splitLinks(links(MAX_LINKS).join(' '))).toMatchObject({ ok: true });
    const text = (n: number) => Array.from({ length: n }, (_, i) => `строка ${i}`);
    expect(splitLinks([...links(MAX_LINKS), ...text(MAX_LINKS)].join('\n'))).toMatchObject({
      ok: true,
    });
    expect(splitLinks([...links(1), ...text(2 * MAX_LINKS)].join('\n'))).toEqual({
      ok: false,
      error: 'too_many',
    });
  });

  it('ссылки без https: тоже считаются ссылками — и в лимите 50', () => {
    expect(splitLinks(`//youtu.be/${YT}\nhttps:youtu.be/${YT}`)).toEqual({
      ok: true,
      links: [`//youtu.be/${YT}`, `https:youtu.be/${YT}`],
    });
    const lines = Array.from({ length: MAX_LINKS + 1 }, (_, i) => `//youtu.be/v${i}`);
    expect(splitLinks(lines.join('\n'))).toEqual({ ok: false, error: 'too_many' });
  });

  it('«//» в тексте — не ссылка; необычная запись ссылки и слишком длинная ссылка не теряются', () => {
    expect(splitLinks(`https://youtu.be/${YT} // тафсир`)).toEqual({
      ok: true,
      links: [`https://youtu.be/${YT}`],
    });
    const lines = Array.from(
      { length: 30 },
      (_, i) => `https://youtu.be/v${String(i).padStart(10, '0')} // часть ${i}`,
    );
    const thirty = splitLinks(lines.join('\n'));
    expect(thirty.ok && thirty.links).toHaveLength(30);
    // полноширинные буквы и обратную косую черту браузер понимает — это тоже ссылки
    const wide = `https://ｙｏｕｔｕ．ｂｅ/${YT}`;
    const slashes = `//\\youtu.be/${YT}`;
    expect(splitLinks(`урок ${wide} и ${slashes}`)).toEqual({ ok: true, links: [wide, slashes] });
    // слишком длинная ссылка не пропадает молча: в списке она станет ошибкой
    const long = `https://youtu.be/${YT}?x=${'a'.repeat(2100)}`;
    expect(splitLinks(`https://youtu.be/${YT} ${long}`)).toEqual({
      ok: true,
      links: [`https://youtu.be/${YT}`, long],
    });
  });

  it('сотни скобок и знаков подряд не замедляют разбор', () => {
    const started = performance.now();
    const r = splitLinks(`${')'.repeat(59_000)}x\nhttps://youtu.be/${YT}${'.'.repeat(30_000)}!`);
    expect(performance.now() - started).toBeLessThan(250);
    expect(r).toEqual({ ok: true, links: [`${')'.repeat(199)}…`, `https://youtu.be/${YT}`] });
  });

  it('длинная строка без ссылки укорачивается', () => {
    const r = splitLinks('ы'.repeat(1000));
    if (!r.ok) throw new Error(r.error);
    expect(r.links[0]!.length).toBeLessThanOrEqual(200);
  });
});
