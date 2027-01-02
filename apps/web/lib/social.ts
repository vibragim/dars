/**
 * Соцсети, ссылки на которые лектор может показать на сайте. Названия — имена
 * сервисов, hosts — их адреса: под подписью «Telegram» не должен открыться чужой сайт.
 */
export const SOCIAL = {
  telegram: { name: 'Telegram', example: 't.me/channel', hosts: ['t.me', 'telegram.me'] },
  youtube: { name: 'YouTube', example: 'youtube.com/@channel', hosts: ['youtube.com', 'youtu.be'] },
  vk: { name: 'VK', example: 'vk.com/group', hosts: ['vk.com', 'vk.ru', 'vkvideo.ru'] },
  rutube: { name: 'Rutube', example: 'rutube.ru/channel/123', hosts: ['rutube.ru'] },
  instagram: { name: 'Instagram', example: 'instagram.com/name', hosts: ['instagram.com'] },
} as const;
export type SocialKey = keyof typeof SOCIAL;
export const SOCIAL_KEYS = Object.keys(SOCIAL) as SocialKey[];

/**
 * Полный адрес страницы в соцсети или null. «t.me/school» тоже подходит:
 * новичок копирует адрес как придётся.
 */
export function socialUrl(key: SocialKey, input: string): string | null {
  const value = input.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (!(SOCIAL[key].hosts as readonly string[]).includes(host)) return null;
  if (url.username || url.password || url.port) return null;
  url.protocol = 'https:';
  return url.href;
}

/** Все заполненные ссылки в полном виде; null — хотя бы одна не подходит. */
export function cleanSocial(links: Record<string, string>): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const key of SOCIAL_KEYS) {
    const value = links[key]?.trim();
    if (!value) continue;
    const url = socialUrl(key, value);
    if (!url) return null;
    out[key] = url;
  }
  return out;
}
