/**
 * Разбор ссылок на ролики YouTube, VK Видео и Rutube для импорта по ссылкам и
 * для плеера урока. Только разбор строки, без сети: адреса, по которым потом
 * идёт сервер, собираются из проверенных id, а не из того, что вставил человек.
 */

export type Platform = 'youtube' | 'rutube' | 'vk';

export type VideoRef =
  | { platform: 'youtube'; id: string; short: boolean }
  /** key — ключ закрытого ролика Rutube (параметр p), без него такой ролик не открыть. */
  | { platform: 'rutube'; id: string; key: string | null; short: boolean }
  /** owner — владелец (у сообщества с минусом), hash — ключ из кода встраивания. */
  | { platform: 'vk'; owner: string; id: string; hash: string | null; short: boolean };

export type LinkError =
  'not_link' | 'unsupported_site' | 'not_video' | 'youtube_playlist' | 'telegram' | 'instagram';

export type ParsedLink = { ok: true; ref: VideoRef } | { ok: false; error: LinkError };

/** Сколько ссылок можно проверить за раз. */
export const MAX_LINKS = 50;
const MAX_INPUT = 2000;

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const RT_ID = /^[0-9a-f]{32}$/;
const RT_KEY = /^[A-Za-z0-9_-]{1,100}$/;
const VK_OWNER = /^-?\d{1,12}$/;
const VK_ID = /^\d{1,12}$/;
const VK_HASH = /^[0-9a-z]{1,40}$/i;
const VK_PATH = /^\/(video|clip)(-?\d{1,12})_(\d{1,12})\/?$/;
const VK_Z = /^(video|clip)(-?\d{1,12})_(\d{1,12})(?:\/|$)/;

const HOSTS: Record<string, Platform | 'telegram' | 'instagram'> = {
  'youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'youtube-nocookie.com': 'youtube',
  'rutube.ru': 'rutube',
  'vk.com': 'vk',
  'vk.ru': 'vk',
  'vkvideo.ru': 'vk',
  't.me': 'telegram',
  'telegram.me': 'telegram',
  'telegram.dog': 'telegram',
  'instagram.com': 'instagram',
  'instagr.am': 'instagram',
};
const PREFIXES = ['www.', 'm.', 'music.', 'new.'];

const fail = (error: LinkError): ParsedLink => ({ ok: false, error });

/** Из кода встраивания (<iframe src="…">) — адрес плеера. */
function iframeSrc(input: string): string | null {
  const m = /<iframe\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(input);
  return m ? (m[1] ?? m[2] ?? '').replace(/&amp;/g, '&') : null;
}

function toUrl(input: string): URL | null {
  let value = input;
  if (value.startsWith('//')) value = `https:${value}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    // «youtu.be/…», «www.youtube.com/watch?v=…» — без https://
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(?:[/?#]|$)/i.test(value)) return null;
    value = `https://${value}`;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function baseHost(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const prefix = PREFIXES.find((p) => host.startsWith(p));
  return prefix ? host.slice(prefix.length) : host;
}

function youtube(url: URL, host: string): ParsedLink {
  const parts = url.pathname.split('/').filter(Boolean);
  const video = (id: string | null | undefined, short = false): ParsedLink =>
    id && YT_ID.test(id)
      ? { ok: true, ref: { platform: 'youtube', id, short } }
      : fail('not_video');
  if (host === 'youtu.be') return parts.length === 1 ? video(parts[0]) : fail('not_video');
  const [first, second] = parts;
  if (first === 'watch' && parts.length === 1) return video(url.searchParams.get('v'));
  if (first === 'playlist' || (first === 'embed' && second === 'videoseries')) {
    return url.searchParams.get('list') ? fail('youtube_playlist') : fail('not_video');
  }
  if (parts.length === 2 && ['shorts', 'live', 'embed', 'v', 'e'].includes(first!)) {
    return video(second, first === 'shorts');
  }
  return fail('not_video');
}

function rutube(url: URL): ParsedLink {
  const parts = url.pathname.split('/').filter(Boolean);
  const last = parts.at(-1)?.toLowerCase() ?? '';
  const shape = parts.slice(0, -1).join('/');
  if (!RT_ID.test(last)) return fail('not_video');
  if (
    ![
      'video',
      'video/private',
      'play/embed',
      'shorts',
      'live/video',
      'live/video/private',
    ].includes(shape)
  ) {
    return fail('not_video');
  }
  const p = url.searchParams.get('p');
  return {
    ok: true,
    ref: {
      platform: 'rutube',
      id: last,
      key: p && RT_KEY.test(p) ? p : null,
      short: shape === 'shorts',
    },
  };
}

function vk(url: URL): ParsedLink {
  const make = (kind: string, owner: string, id: string, hash: string | null): ParsedLink => {
    // «-001234567» и «-1234567» — один владелец: без нулей в начале повторы находятся
    const o = Number(owner);
    const v = Number(id);
    if (o === 0 || v === 0) return fail('not_video');
    return {
      ok: true,
      ref: { platform: 'vk', owner: String(o), id: String(v), hash, short: kind === 'clip' },
    };
  };
  if (url.pathname === '/video_ext.php') {
    const owner = url.searchParams.get('oid') ?? '';
    const id = url.searchParams.get('id') ?? '';
    const hash = url.searchParams.get('hash');
    if (!VK_OWNER.test(owner) || !VK_ID.test(id)) return fail('not_video');
    return make('video', owner, id, hash && VK_HASH.test(hash) ? hash : null);
  }
  const path = VK_PATH.exec(url.pathname);
  if (path) return make(path[1]!, path[2]!, path[3]!, null);
  // ролик, открытый поверх ленты или раздела: vk.com/videos-1?z=video-1_2%2Fpl_…
  const z = VK_Z.exec(url.searchParams.get('z') ?? '');
  if (z) return make(z[1]!, z[2]!, z[3]!, null);
  return fail('not_video');
}

/** Ссылка на ролик → платформа и id. Понятная ошибка, если это не ролик или сайт не тот. */
export function parseVideoLink(input: string): ParsedLink {
  if (input.length > MAX_INPUT) return fail('not_link');
  const text = input.trim();
  const url = toUrl(iframeSrc(text) ?? text);
  if (!url) return fail('not_link');
  // «https://youtube.com@evil.example/…» и подобное — не наш адрес
  if (url.username || url.password) return fail('unsupported_site');
  const host = baseHost(url);
  const kind = HOSTS[host];
  if (!kind) return fail('unsupported_site');
  if (kind === 'telegram' || kind === 'instagram') return fail(kind);
  if (kind === 'youtube') return youtube(url, host);
  if (kind === 'rutube') return rutube(url);
  return vk(url);
}

/** id ролика в БД (content_items.external_id). */
export function externalIdOf(ref: VideoRef): string {
  return ref.platform === 'vk' ? `${ref.owner}_${ref.id}` : ref.id;
}

/** Ключ для поиска повторов: один ролик по разным ссылкам — один ключ. */
export function refKey(ref: VideoRef): string {
  return `${ref.platform}:${externalIdOf(ref)}`;
}

/** Ссылка на страницу ролика — для кабинета и журнала. */
export function watchUrl(ref: VideoRef): string {
  switch (ref.platform) {
    case 'youtube':
      return ref.short
        ? `https://www.youtube.com/shorts/${ref.id}`
        : `https://www.youtube.com/watch?v=${ref.id}`;
    case 'rutube': {
      const key = ref.key ? `?p=${ref.key}` : '';
      if (ref.short) return `https://rutube.ru/shorts/${ref.id}/${key}`;
      return ref.key
        ? `https://rutube.ru/video/private/${ref.id}/${key}`
        : `https://rutube.ru/video/${ref.id}/`;
    }
    case 'vk':
      return `https://vkvideo.ru/${ref.short ? 'clip' : 'video'}${ref.owner}_${ref.id}`;
  }
}

/**
 * Ссылка, которая разбирается обратно в тот же ролик (с ключом Rutube и hash
 * VK): кабинет получает её в проверке и присылает на «Добавить».
 */
export function canonicalLink(ref: VideoRef): string {
  return ref.platform === 'vk' && ref.hash ? embedSrc(ref)! : watchUrl(ref);
}

/**
 * Адрес встроенного плеера VK или Rutube (content_items.embed_url). У YouTube
 * плеер собирается по id ролика при показе, здесь — null.
 */
export function embedSrc(ref: VideoRef): string | null {
  switch (ref.platform) {
    case 'youtube':
      return null;
    case 'rutube':
      return `https://rutube.ru/play/embed/${ref.id}/${ref.key ? `?p=${ref.key}` : ''}`;
    case 'vk':
      return `https://vkvideo.ru/video_ext.php?oid=${ref.owner}&id=${ref.id}${ref.hash ? `&hash=${ref.hash}` : ''}`;
  }
}

/**
 * Похоже на ссылку: со схемой (https://…, https:…, https:\\…), без неё (//…)
 * или адрес сайта (youtu.be/…). После схемы или «//» нужно имя сайта: «//»
 * в тексте («урок // тафсир») ссылкой не считается.
 */
const LINK_LIKE =
  /^(?:https?:[/\\]*[a-z0-9]|\/\/[/\\]*[a-z0-9]|[a-z][a-z0-9+.-]*:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#:]|$))/i;

/**
 * Запись — ссылка, если похожа на неё или если разбор видит в ней ролик (так
 * браузер понимает и полноширинные буквы, и обратную косую черту). Длинная
 * ссылка остаётся записью и станет ошибкой в списке, а не пропадёт молча.
 */
const isLink = (token: string) =>
  LINK_LIKE.test(token) || (token.length <= MAX_INPUT && parseVideoLink(token).ok);
/** Скобки, кавычки и знаки препинания вокруг ссылки в тексте. */
const OPENERS = new Set('(<[«"\'“„‹');
const CLOSERS = new Set(')>]»"\'”“›.,!?:;');

/** Без скобок и знаков по краям. Циклом, а не regex: тот на длинных строках работал секунды. */
function unwrap(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && OPENERS.has(token[start]!)) start++;
  while (end > start && CLOSERS.has(token[end - 1]!)) end--;
  return token.slice(start, end);
}
/** Записей (ссылок и строк без ссылки) — не больше стольких: каждая станет строкой списка. */
export const MAX_ENTRIES = 2 * MAX_LINKS;
const LINE_SHOWN = 200;

/**
 * Текст из поля «ссылки» → отдельные записи. В строке ищутся ссылки (через
 * пробел, запятую или точку с запятой); слова и скобки вокруг них пропускаются.
 * Строка совсем без ссылки — одна запись целиком: человек увидит её ошибкой,
 * а не потеряет молча. Код встраивания (<iframe …>) — одна запись.
 */
export function splitLinks(
  text: string,
): { ok: true; links: string[] } | { ok: false; error: 'empty' | 'too_many' } {
  const links: string[] = [];
  let linkCount = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/<iframe\b/i.test(line)) {
      links.push(line);
      linkCount++;
      continue;
    }
    const found = line
      .split(/[\s,;]+/)
      .map(unwrap)
      .filter(isLink);
    if (found.length) {
      links.push(...found);
      linkCount += found.length;
    } else {
      links.push(line.length > LINE_SHOWN ? `${line.slice(0, LINE_SHOWN - 1)}…` : line);
    }
  }
  if (links.length === 0) return { ok: false, error: 'empty' };
  if (linkCount > MAX_LINKS || links.length > MAX_ENTRIES) return { ok: false, error: 'too_many' };
  return { ok: true, links };
}
