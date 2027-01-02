/**
 * Ссылка на пост открытого канала Telegram — например, на аудио урока.
 *
 * Слушатель открывает её у себя (кнопка «Слушать в Telegram»), поэтому
 * принимаем только то, что откроется без подписки: пост канала с публичным
 * именем. Закрытые каналы (t.me/c/…), приглашения и служебные адреса — нет.
 */

export type TelegramPost = {
  /** Имя канала строчными буквами: имена в Telegram не различают регистр. */
  channel: string;
  post: number;
  /** Приведённая ссылка: https://t.me/<канал>/<пост>. */
  url: string;
};

/** Регулярное выражение для CHECK в базе: ровно приведённый вид ссылки. */
export const TELEGRAM_POST_URL = '^https://t\\.me/[a-z][a-z0-9_]{2,30}[a-z0-9]/[1-9][0-9]{0,9}$';

/**
 * Пост канала: https://t.me/<канал>/<пост>, также telegram.me и telegram.dog,
 * адрес без https:// и страница канала в браузере (t.me/s/…). Хвост после
 * ? или # не важен. Сразу за // — только сам адрес: логин, порт и любые
 * другие сайты не подходят. Разбор без URL: модуль общий для браузера,
 * сервера и базы.
 */
const LINK =
  /^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/(?:s\/)?([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/i;
/** Имя канала: латиница, цифры и _, от 4 до 32 знаков, начинается с буквы, не кончается на _. */
const CHANNEL = /^[A-Za-z][A-Za-z0-9_]{2,30}[A-Za-z0-9]$/;
const POST = /^[1-9][0-9]{0,9}$/;
/** Служебные адреса t.me того же вида, что и пост канала. */
const RESERVED = new Set([
  'addemoji',
  'addlist',
  'addstickers',
  'addtheme',
  'boost',
  'confirmphone',
  'contact',
  'giftcode',
  'invoice',
  'joinchat',
  'login',
  'proxy',
  'setlanguage',
  'share',
  'socks',
]);
/** Посты в Telegram нумеруются 32-битным числом. */
const MAX_POST = 2 ** 31 - 1;
const MAX_LENGTH = 2000;

export function telegramPost(input: string): TelegramPost | null {
  const text = input.trim();
  if (!text || text.length > MAX_LENGTH) return null;
  const match = LINK.exec(text);
  if (!match) return null;
  const [, channel = '', post = ''] = match;
  if (!CHANNEL.test(channel) || RESERVED.has(channel.toLowerCase())) return null;
  if (!POST.test(post) || Number(post) > MAX_POST) return null;
  const name = channel.toLowerCase();
  return { channel: name, post: Number(post), url: `https://t.me/${name}/${post}` };
}
