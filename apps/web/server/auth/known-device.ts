/** Сколько разных людей помнит одно устройство: семейный планшет, компьютер в мечети. */
const MAX_TAGS = 8;
const TAG = /^[\w-]{43}$/;

/**
 * Метки знакомых людей в cookie устройства. Сами метки ничего не открывают: они
 * решают только, слать ли письмо «вход с нового устройства».
 */
export function addDeviceTag(
  cookie: string | undefined,
  tag: string,
): { known: boolean; value: string } {
  const tags = (cookie ?? '').split('.').filter((t) => TAG.test(t));
  return {
    known: tags.includes(tag),
    value: [tag, ...tags.filter((t) => t !== tag)].slice(0, MAX_TAGS).join('.'),
  };
}
