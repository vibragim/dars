import 'server-only';
import { pickText } from '@it/shared';
import { env } from './env';
import { buildPodcastXml } from './rss';
import { library } from './services';
import { getSite, getSiteText } from './site-config';

/** RSS подкаста: серия (slug) или все аудиоуроки сайта. null — ленты нет. */
export async function podcastResponse(collectionSlug?: string): Promise<Response> {
  const data = await library().podcast(collectionSlug);
  if (!data) return new Response('Not found', { status: 404 });
  // Лента общая для всех (кэшируется публично): язык — основной язык сайта, не из cookie.
  const site = await getSite();
  const main = site['site.locales'].default;
  const ctx = { locale: main, main };
  const siteText = await getSiteText(main);
  const base = env().APP_URL;
  const text = (v: Parameters<typeof pickText>[0]) => pickText(v, ctx.locale, ctx.main);
  const body = buildPodcastXml({
    title: data.collection ? text(data.collection.title) : siteText.name,
    description: data.collection ? text(data.collection.description) : siteText.description,
    link: data.collection ? `${base}/p/${data.collection.slug}` : `${base}/lectures`,
    self: data.collection
      ? `${base}/feeds/s/${data.collection.slug}.xml`
      : `${base}/feeds/audio.xml`,
    language: site['site.locales'].default,
    author: siteText.name,
    image: `${base}${site['site.assets']}/icon-512.png`,
    items: data.items.map((i) => ({
      title: text(i.title),
      description: text(i.description),
      link: `${base}/l/${i.slug}`,
      audioUrl: `${base}/media/audio/${i.slug}`,
      audioBytes: i.bytes,
      durationSec: i.durationSec,
      publishedAt: i.publishedAt ?? new Date(0),
    })),
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=900',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
