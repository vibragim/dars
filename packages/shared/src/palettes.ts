/**
 * Палитры оформления. Владелец сайта выбирает готовую палитру, а не отдельные
 * цвета: контраст каждой проверен тестом (WCAG AA). Файл
 * apps/web/app/palettes.css строится из этих значений, см. palettes.test.ts.
 */
export type PaletteTokens = {
  bg: string;
  surface: string;
  'surface-2': string;
  line: string;
  /** Рамка полей ввода: темнее обычной, чтобы поле было видно (WCAG 1.4.11, 3:1). */
  field: string;
  ink: string;
  'ink-2': string;
  accent: string;
  'on-accent': string;
  danger: string;
  success: string;
};

const STATUS_LIGHT = { danger: '#a3261b', success: '#2e6b3f' };
const STATUS_DARK = { danger: '#ff8a7a', success: '#7ed49a' };

export const PALETTE_KEYS = ['gold', 'emerald', 'blue'] as const;
export type PaletteKey = (typeof PALETTE_KEYS)[number];

export const PALETTES: Record<PaletteKey, { light: PaletteTokens; dark: PaletteTokens }> = {
  gold: {
    light: {
      bg: '#fbf8f2',
      surface: '#ffffff',
      'surface-2': '#f1e8d9',
      line: '#e3d7c4',
      field: '#8b8274',
      ink: '#241c12',
      'ink-2': '#6b6256',
      accent: '#8a5e22',
      'on-accent': '#ffffff',
      ...STATUS_LIGHT,
    },
    dark: {
      bg: '#17120d',
      surface: '#221b14',
      'surface-2': '#2e251b',
      line: '#3a2f23',
      field: '#7c7162',
      ink: '#f3eadb',
      'ink-2': '#b8ad9c',
      accent: '#d6a955',
      'on-accent': '#17120d',
      ...STATUS_DARK,
    },
  },
  emerald: {
    light: {
      bg: '#f5faf7',
      surface: '#ffffff',
      'surface-2': '#e0eee6',
      line: '#c9ddd1',
      field: '#76897f',
      ink: '#10211a',
      'ink-2': '#50635a',
      accent: '#0b6b4a',
      'on-accent': '#ffffff',
      ...STATUS_LIGHT,
    },
    dark: {
      bg: '#0c1612',
      surface: '#14211b',
      'surface-2': '#1c2e26',
      line: '#294036',
      field: '#647b70',
      ink: '#e4f2ea',
      'ink-2': '#a2b8ad',
      accent: '#5fcb9c',
      'on-accent': '#0c1612',
      ...STATUS_DARK,
    },
  },
  blue: {
    light: {
      bg: '#f6f8fc',
      surface: '#ffffff',
      'surface-2': '#e3eaf6',
      line: '#cdd8ea',
      field: '#798497',
      ink: '#131c2b',
      'ink-2': '#556074',
      accent: '#1f5fa8',
      'on-accent': '#ffffff',
      ...STATUS_LIGHT,
    },
    dark: {
      bg: '#0e131b',
      surface: '#171e29',
      'surface-2': '#202a39',
      line: '#2f3c50',
      field: '#697588',
      ink: '#e6edf7',
      'ink-2': '#a7b3c5',
      accent: '#82b4f0',
      'on-accent': '#0e131b',
      ...STATUS_DARK,
    },
  },
};

const block = (indent: string, selector: string, tokens: PaletteTokens, scheme: string) =>
  [
    `${indent}${selector} {`,
    ...Object.entries(tokens).map(([name, value]) => `${indent}  --${name}: ${value};`),
    `${indent}  color-scheme: ${scheme};`,
    `${indent}}`,
  ].join('\n');

/** Содержимое palettes.css. Палитра выбирается атрибутом data-palette на <html>. */
export function renderPalettesCss(): string {
  const parts = PALETTE_KEYS.flatMap((key) => {
    const root = `:root[data-palette='${key}']`;
    const { light, dark } = PALETTES[key];
    return [
      block('', root, light, 'light'),
      `@media (prefers-color-scheme: dark) {\n${block('  ', `${root}:not([data-theme='light'])`, dark, 'dark')}\n}`,
      block('', `${root}[data-theme='dark']`, dark, 'dark'),
    ];
  });
  return `/* Файл построен из packages/shared/src/palettes.ts, вручную не править.\n   Обновить: pnpm vitest run palettes -u */\n${parts.join('\n\n')}\n`;
}
