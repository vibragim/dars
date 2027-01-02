import { describe, expect, it } from 'vitest';
import { securityHeaders } from './security-headers';

describe('securityHeaders', () => {
  const byKey = new Map(securityHeaders.map((h) => [h.key.toLowerCase(), h.value]));

  it.each([
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'strict-origin-when-cross-origin'],
    ['x-frame-options', 'DENY'],
  ])('%s = %s', (key, value) => {
    expect(byKey.get(key)).toBe(value);
  });

  it('запрещает камеру, микрофон и геолокацию', () => {
    const policy = byKey.get('permissions-policy') ?? '';
    for (const feature of ['camera=()', 'microphone=()', 'geolocation=()']) {
      expect(policy).toContain(feature);
    }
  });

  it('включает HSTS не меньше чем на год', () => {
    const maxAge = Number(/max-age=(\d+)/.exec(byKey.get('strict-transport-security') ?? '')?.[1]);
    expect(maxAge).toBeGreaterThanOrEqual(31_536_000);
  });
});
