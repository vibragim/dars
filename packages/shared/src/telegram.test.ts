import { describe, expect, it } from 'vitest';
import { TELEGRAM_POST_URL, telegramPost } from './telegram';

const url = (input: string) => telegramPost(input)?.url ?? null;

describe('telegramPost', () => {
  it('принимает ссылку на пост открытого канала и приводит её к одному виду', () => {
    expect(telegramPost('https://t.me/lectures_channel/70')).toEqual({
      channel: 'lectures_channel',
      post: 70,
      url: 'https://t.me/lectures_channel/70',
    });
    // так ссылку копируют из приложения и из браузера
    expect(url('t.me/lectures_channel/70')).toBe('https://t.me/lectures_channel/70');
    expect(url('http://t.me/lectures_channel/70')).toBe('https://t.me/lectures_channel/70');
    expect(url('  https://t.me/lectures_channel/70/  ')).toBe('https://t.me/lectures_channel/70');
    expect(url('https://t.me/s/lectures_channel/70')).toBe('https://t.me/lectures_channel/70');
    expect(url('https://telegram.me/lectures_channel/70')).toBe('https://t.me/lectures_channel/70');
    expect(url('https://telegram.dog/lectures_channel/70')).toBe(
      'https://t.me/lectures_channel/70',
    );
    expect(url('https://T.ME/Lectures_Channel/70')).toBe('https://t.me/lectures_channel/70');
  });

  it('отбрасывает хвост ссылки: ?single, комментарии, якорь', () => {
    expect(url('https://t.me/lectures_channel/70?single')).toBe('https://t.me/lectures_channel/70');
    expect(url('https://t.me/lectures_channel/70?comment=12')).toBe(
      'https://t.me/lectures_channel/70',
    );
    expect(url('https://t.me/lectures_channel/70?embed=1&mode=tme#x')).toBe(
      'https://t.me/lectures_channel/70',
    );
  });

  it('не принимает ссылки, по которым слушатель не откроет пост', () => {
    // закрытый канал: пост видят только подписчики
    expect(telegramPost('https://t.me/c/1612576221/70')).toBeNull();
    // приглашения и служебные адреса
    expect(telegramPost('https://t.me/+AbCdEf123456')).toBeNull();
    expect(telegramPost('https://t.me/joinchat/12345678')).toBeNull();
    expect(telegramPost('https://t.me/addstickers/12345')).toBeNull();
    expect(telegramPost('https://t.me/share/12345')).toBeNull();
    // канал без поста, лишние части адреса
    expect(telegramPost('https://t.me/lectures_channel')).toBeNull();
    expect(telegramPost('https://t.me/lectures_channel/')).toBeNull();
    expect(telegramPost('https://t.me/lectures_channel/70/71')).toBeNull();
    expect(telegramPost('https://t.me//lectures_channel/70')).toBeNull();
    expect(telegramPost('https://t.me/s/lectures_channel')).toBeNull();
    // номер поста — только число без нулей впереди и в пределах Telegram
    expect(telegramPost('https://t.me/lectures_channel/0')).toBeNull();
    expect(telegramPost('https://t.me/lectures_channel/070')).toBeNull();
    expect(telegramPost('https://t.me/lectures_channel/70a')).toBeNull();
    expect(telegramPost('https://t.me/lectures_channel/2147483648')).toBeNull();
    expect(url('https://t.me/lectures_channel/2147483647')).toBe(
      'https://t.me/lectures_channel/2147483647',
    );
  });

  it('имя канала — как в Telegram: латиница, цифры и _, от 4 до 32 знаков', () => {
    expect(url('https://t.me/abcd/1')).toBe('https://t.me/abcd/1');
    expect(url(`https://t.me/a${'b'.repeat(31)}/1`)).toBe(`https://t.me/a${'b'.repeat(31)}/1`);
    expect(telegramPost('https://t.me/abc/1')).toBeNull();
    expect(telegramPost(`https://t.me/a${'b'.repeat(32)}/1`)).toBeNull();
    expect(telegramPost('https://t.me/1channel/1')).toBeNull();
    expect(telegramPost('https://t.me/_channel/1')).toBeNull();
    expect(telegramPost('https://t.me/channel_/1')).toBeNull();
    expect(telegramPost('https://t.me/канал_лекций/1')).toBeNull();
    expect(telegramPost('https://t.me/%D0%BA%D0%B0%D0%BD%D0%B0%D0%BB/1')).toBeNull();
    expect(telegramPost('https://t.me/chan%2Fnel/1')).toBeNull();
  });

  it('не принимает другие сайты, схемы и адреса с логином или портом', () => {
    expect(telegramPost('https://example.ru/lectures_channel/70')).toBeNull();
    expect(telegramPost('https://t.me.example.ru/lectures_channel/70')).toBeNull();
    expect(telegramPost('https://example.ru/?u=t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('https://web.telegram.org/k/#@lectures_channel')).toBeNull();
    expect(telegramPost('https://user@t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('https://user:pass@t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('https://t.me:8443/lectures_channel/70')).toBeNull();
    expect(telegramPost('javascript:alert(1)//t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('tg://resolve?domain=lectures_channel&post=70')).toBeNull();
    expect(telegramPost('ftp://t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('//t.me/lectures_channel/70')).toBeNull();
    expect(telegramPost('t.me\\lectures_channel\\70')).toBeNull();
    expect(telegramPost('')).toBeNull();
    expect(telegramPost('   ')).toBeNull();
    expect(telegramPost('просто текст')).toBeNull();
    expect(telegramPost(`https://t.me/lectures_channel/70?${'a'.repeat(3000)}`)).toBeNull();
  });

  it('проверка базы данных пропускает ровно то, что выдаёт разбор', () => {
    const re = new RegExp(TELEGRAM_POST_URL);
    for (const link of [
      'https://t.me/lectures_channel/70',
      'https://t.me/abcd/1',
      'https://t.me/lectures_channel/2147483647',
      `https://t.me/a${'b'.repeat(31)}/1`,
    ]) {
      expect(re.test(link)).toBe(true);
      expect(url(link)).toBe(link);
    }
    for (const link of [
      'https://t.me/Lectures_Channel/70', // в базе — только приведённый вид
      'http://t.me/lectures_channel/70',
      'https://t.me/lectures_channel/70?single',
      'https://t.me/lectures_channel/070',
      'https://t.me/c/1612576221/70',
      'https://t.me/lectures_channel/70\n',
      'javascript:alert(1)',
    ]) {
      expect(re.test(link)).toBe(false);
    }
  });
});
