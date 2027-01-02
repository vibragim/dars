/**
 * Заголовки безопасности для всех ответов.
 * CSP с nonce ставит proxy.ts (lib/csp.ts): статическая CSP ломает
 * встроенные скрипты Next.js.
 */
export const securityHeaders: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  // В разработке next.config.ts убирает HSTS; в проде его также ставит Caddy.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];
