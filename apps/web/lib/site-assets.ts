/** Файлы логотипа, загруженного в кабинете: имя → сторона квадрата в пикселях. */
export const BRAND_FILES = {
  'icon-192.png': 192,
  'icon-512.png': 512,
  'icon-maskable-512.png': 512,
  'apple-touch-icon.png': 180,
} as const;
export type BrandFile = keyof typeof BRAND_FILES;
export const BRAND_FILE_NAMES = Object.keys(BRAND_FILES) as BrandFile[];

export const BRAND_PREFIX = '/media/brand/';

/**
 * Адреса логотипа и иконок. У профиля есть SVG; логотип из кабинета — только
 * PNG: чужой SVG может нести скрипты, поэтому его не принимаем.
 */
export function siteAssets(base: string): { mark: string; svg: string | null; apple: string } {
  const uploaded = base.startsWith(BRAND_PREFIX);
  return {
    mark: uploaded ? `${base}/icon-192.png` : `${base}/mark.svg`,
    svg: uploaded ? null : `${base}/icon.svg`,
    apple: `${base}/apple-touch-icon.png`,
  };
}
