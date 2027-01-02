import type { MetadataRoute } from 'next';
import { env } from '@/server/env';
import { library, news, questions } from '@/server/services';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = env().APP_URL;
  const [{ lessons, collections }, answers, posts] = await Promise.all([
    library().sitemap(),
    questions()
      .sitemap()
      .catch((error: unknown) => {
        // без ответов карта сайта всё равно нужна
        console.error('sitemap: answers', (error as Error).name);
        return [];
      }),
    news()
      .sitemap()
      .catch((error: unknown) => {
        console.error('sitemap: news', (error as Error).name);
        return [];
      }),
  ]);
  return [
    { url: `${base}/`, changeFrequency: 'daily', priority: 1 },
    { url: `${base}/lectures`, changeFrequency: 'daily', priority: 0.9 },
    ...(answers.length > 0
      ? [{ url: `${base}/questions`, changeFrequency: 'daily' as const, priority: 0.7 }]
      : []),
    ...(posts.length > 0
      ? [{ url: `${base}/news`, changeFrequency: 'daily' as const, priority: 0.7 }]
      : []),
    ...collections.map((c) => ({
      url: `${base}/p/${c.slug}`,
      lastModified: c.updatedAt,
      priority: 0.8,
    })),
    ...lessons.map((l) => ({
      url: `${base}/l/${l.slug}`,
      lastModified: l.updatedAt,
      priority: 0.6,
    })),
    ...answers.map((a) => ({
      url: `${base}/q/${a.number}`,
      lastModified: a.updatedAt,
      priority: 0.5,
    })),
    ...posts.map((p) => ({
      url: `${base}${p.path}`,
      lastModified: p.updatedAt,
      priority: 0.5,
    })),
  ];
}
