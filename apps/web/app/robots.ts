import type { MetadataRoute } from 'next';
import { env } from '@/server/env';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return {
    // «/me$» — точное совпадение: префикс «/me» закрыл бы и обложки /media/.
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/', '/auth/', '/me$', '/studio'] }],
    sitemap: `${env().APP_URL}/sitemap.xml`,
  };
}
