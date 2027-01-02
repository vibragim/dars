/** Домен Yandex SmartCaptcha (сервис в РФ): скрипт виджета и его iframe. */
export const CAPTCHA_ORIGIN = 'https://smartcaptcha.yandexcloud.net';

/**
 * Встроенные плееры уроков. iframe создаётся только после нажатия «Смотреть»,
 * до этого браузер слушателя к этим доменам не обращается.
 */
export const EMBED_ORIGINS = [
  'https://vk.com',
  // VK переехал на vk.ru (июль 2026), старые ссылки vk.com продолжают работать
  'https://vk.ru',
  'https://vkvideo.ru',
  'https://rutube.ru',
  'https://www.youtube-nocookie.com',
] as const;

/**
 * Картинки YouTube для кабинета: сервер в России их не получает, поэтому обложки
 * новых роликов доносит браузер преподавателя (ADR 0031). Страницы слушателя сюда
 * не обращаются. Директива общая: при переходах внутри сайта действует CSP той
 * страницы, с которой человек начал.
 */
export const COVER_ORIGIN = 'https://i.ytimg.com';

/**
 * Строгая CSP с nonce. Скрипты — только наши (nonce + strict-dynamic),
 * никаких внешних CDN; исключение — виджет капчи. Внешние iframe — только
 * капча и плееры уроков.
 */
export function buildCsp(nonce: string, { dev }: { dev: boolean }): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    // Виджет капчи подгружает свои стили и обращается к своему серверу.
    'style-src': ["'self'", `'nonce-${nonce}'`, CAPTCHA_ORIGIN],
    'img-src': ["'self'", 'blob:', 'data:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", CAPTCHA_ORIGIN, COVER_ORIGIN, ...(dev ? ['ws:'] : [])],
    'frame-src': [CAPTCHA_ORIGIN, ...EMBED_ORIGINS],
    'media-src': ["'self'", 'blob:'],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  if (!dev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

/** 128 бит случайности в base64 — новый для каждого запроса. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
