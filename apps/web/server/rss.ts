/**
 * RSS-лента подкаста (RSS 2.0 + теги iTunes): её принимают Яндекс Музыка,
 * Apple Podcasts, «Подкасты» Google и подкаст-приложения.
 */
export type PodcastFeed = {
  title: string;
  description: string;
  /** Страница сайта, к которой относится лента. */
  link: string;
  /** Адрес самой ленты. */
  self: string;
  language: string;
  author: string;
  image: string;
  items: Array<{
    title: string;
    description: string;
    link: string;
    audioUrl: string;
    audioBytes: number;
    durationSec: number | null;
    publishedAt: Date;
  }>;
};

/** Экранирование для XML: & < > " ' и управляющие символы, которые XML запрещает. */
export function xml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '') // одинокие суррогаты
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildPodcastXml(feed: PodcastFeed): string {
  const lastBuild = feed.items[0]?.publishedAt ?? new Date(0);
  const items = feed.items
    .map(
      (i) => `    <item>
      <title>${xml(i.title)}</title>
      <link>${xml(i.link)}</link>
      <guid isPermaLink="true">${xml(i.link)}</guid>
      <pubDate>${i.publishedAt.toUTCString()}</pubDate>
      <description>${xml(i.description || i.title)}</description>
      <enclosure url="${xml(i.audioUrl)}" length="${i.audioBytes}" type="audio/x-m4a"/>${
        i.durationSec
          ? `\n      <itunes:duration>${Math.round(i.durationSec)}</itunes:duration>`
          : ''
      }
      <itunes:explicit>false</itunes:explicit>
    </item>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(feed.title)}</title>
    <link>${xml(feed.link)}</link>
    <atom:link href="${xml(feed.self)}" rel="self" type="application/rss+xml"/>
    <description>${xml(feed.description || feed.title)}</description>
    <language>${xml(feed.language)}</language>
    <lastBuildDate>${lastBuild.toUTCString()}</lastBuildDate>
    <itunes:author>${xml(feed.author)}</itunes:author>
    <itunes:image href="${xml(feed.image)}"/>
    <image>
      <url>${xml(feed.image)}</url>
      <title>${xml(feed.title)}</title>
      <link>${xml(feed.link)}</link>
    </image>
    <itunes:category text="Religion &amp; Spirituality">
      <itunes:category text="Islam"/>
    </itunes:category>
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
${items}
  </channel>
</rss>
`;
}
