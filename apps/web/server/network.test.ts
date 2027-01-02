import { describe, expect, it } from 'vitest';
import { networkOf } from './network';

describe('networkOf', () => {
  it('у IPv4 — сам адрес', () => {
    expect(networkOf('203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });
  it('у IPv6 — сеть /64: другой адрес того же дома считается вместе', () => {
    const home = networkOf('2a00:1fa0:4:5::1');
    expect(home).toBe('2a00:1fa0:4:5::/64');
    expect(networkOf('2A00:1FA0:0004:0005:abcd:1:2:3')).toBe(home);
    expect(networkOf('2a00:1fa0:4:6::1')).not.toBe(home);
    expect(networkOf('::1')).toBe('0:0:0:0::/64');
    expect(networkOf('2a00::')).toBe('2a00:0:0:0::/64');
    expect(networkOf('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
  });
  it('не адрес — как есть', () => {
    expect(networkOf('unknown')).toBe('unknown');
  });
});
