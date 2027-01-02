import { isIPv6 } from 'node:net';

/**
 * Ключ сети для ограничений «не чаще стольких раз». У IPv6 один дом или телефон
 * получает целую сеть /64 и меняет адреса в ней сколько угодно, поэтому считаем
 * сеть. IPv4 внутри IPv6 (::ffff:1.2.3.4) — обычный IPv4.
 */
export function networkOf(ip: string): string {
  const address = ip.split('%')[0]!; // fe80::1%eth0 — без имени интерфейса
  if (!isIPv6(address)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  // разбор адреса у URL стандартный: сжатая запись, регистр и хвост в виде IPv4
  const [head = '', tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const groups = [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  return `${groups.slice(0, 4).join(':')}::/64`;
}
