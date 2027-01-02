import type { MetadataRoute } from 'next';
import { directionOf, PALETTES } from '@it/shared';
import { siteAssets } from '@/lib/site-assets';
import { getSite, getSiteText } from '@/server/site-config';

// Название и иконки берутся из настроек сайта, поэтому не на этапе сборки.
export const dynamic = 'force-dynamic';

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const site = await getSite();
  const locale = site['site.locales'].default;
  const { name, description } = await getSiteText(locale);
  const palette = PALETTES[site['site.palette']];
  const assets = site['site.assets'];
  const { svg } = siteAssets(assets);
  return {
    id: '/',
    name,
    short_name: name,
    description,
    lang: locale,
    dir: directionOf(locale),
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: palette.light.bg,
    theme_color: palette.dark.bg,
    icons: [
      { src: `${assets}/icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${assets}/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: `${assets}/icon-maskable-512.png`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      ...(svg ? [{ src: svg, sizes: 'any', type: 'image/svg+xml' }] : []),
    ],
  };
}
