import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { securityHeaders } from './lib/security-headers';

// Next.js ищет .env только в apps/web, а в репозитории он один, в корне.
// Уже заданные переменные файл не перезаписывает.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Версия сборки: по ней service worker обновляется и чистит старый кэш.
  env: { NEXT_PUBLIC_APP_VERSION: process.env.APP_VERSION ?? Date.now().toString(36) },
  transpilePackages: ['@it/shared', '@it/db'],
  serverExternalPackages: ['@node-rs/argon2'],
  async headers() {
    // HSTS по HTTP браузеры игнорируют, а на localhost он мешает; включаем только в проде.
    const headers =
      process.env.NODE_ENV === 'production'
        ? securityHeaders
        : securityHeaders.filter((h) => h.key !== 'Strict-Transport-Security');
    return [
      { source: '/:path*', headers: [...headers] },
      // В адресе — версия pdf.js: файлы под ним не меняются.
      {
        source: '/pdfjs/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
      // Service worker всегда свежий, иначе обновление сайта застрянет у пользователей.
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

export default createNextIntlPlugin('./i18n/request.ts')(nextConfig);
