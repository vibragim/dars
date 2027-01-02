import { describe, expect, it } from 'vitest';
import { isPublicIp, parseLetter } from '../src/core/letter';

describe('письмо хостинга', () => {
  it('обычный вид: каждое значение в своей строке', () => {
    expect(
      parseLetter(`Здравствуйте! Ваш сервер готов.
IP-адрес: 203.0.113.10
Логин: root
Пароль: aB3$kd,9.
Порт SSH: 2222`),
    ).toEqual({ host: '203.0.113.10', user: 'root', password: 'aB3$kd,9.', port: 2222 });
  });

  it('по-английски и без порта', () => {
    expect(parseLetter('Server IP = 203.0.113.10\nUsername: ubuntu\nPassword: p=a:ss\n')).toEqual({
      host: '203.0.113.10',
      user: 'ubuntu',
      password: 'p=a:ss',
    });
  });

  it('значения на следующей строке и таблица', () => {
    expect(parseLetter('IP\n203.0.113.10\nЛогин\nroot\nПароль\nqwe123\nПорт\n22')).toEqual({
      host: '203.0.113.10',
      user: 'root',
      password: 'qwe123',
      port: 22,
    });
    expect(parseLetter('Логин\troot\nПароль\tqwe123')).toEqual({
      user: 'root',
      password: 'qwe123',
    });
  });

  it('вход в панель хостинга не путаем со входом на сервер', () => {
    expect(
      parseLetter(`Панель управления: https://hosting.example
Логин: client-501
Пароль: panelpass
Доступ к серверу 10.0.0.4 / 203.0.113.10
Логин для SSH: root
Пароль для SSH: serverpass`),
    ).toEqual({ host: '203.0.113.10', user: 'root', password: 'serverpass' });
  });

  it('готовая команда ssh', () => {
    expect(parseLetter('ssh root@203.0.113.10 -p 2200\nПароль: x1')).toEqual({
      host: '203.0.113.10',
      user: 'root',
      port: 2200,
      password: 'x1',
    });
    expect(parseLetter('ssh -p 2201 admin@vps.example.ru')).toEqual({
      host: 'vps.example.ru',
      user: 'admin',
      port: 2201,
    });
  });

  it('посторонний текст ничего не даёт', () => {
    expect(parseLetter('Ассаламу алейкум! Пароль придёт позже.')).toEqual({});
    expect(parseLetter('')).toEqual({});
  });

  it('внутренние адреса — не адрес сайта', () => {
    for (const ip of [
      '10.1.2.3',
      '192.168.1.1',
      '172.16.0.1',
      '127.0.0.1',
      '100.64.0.1',
      '999.1.1.1',
    ])
      expect(isPublicIp(ip)).toBe(false);
    expect(isPublicIp('203.0.113.10')).toBe(true);
    expect(isPublicIp('172.32.0.1')).toBe(true);
  });
});
