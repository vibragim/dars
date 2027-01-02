import { describe, expect, it } from 'vitest';
import { PALETTE_KEYS, PALETTES, renderPalettesCss } from './palettes';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('палитры', () => {
  const cases = PALETTE_KEYS.flatMap((key) =>
    (['light', 'dark'] as const).map((scheme) => ({ key, scheme })),
  );

  it.each(cases)('$key/$scheme: текст читается на всех фонах (WCAG AA)', ({ key, scheme }) => {
    const p = PALETTES[key][scheme];
    for (const background of [p.bg, p.surface, p['surface-2']]) {
      for (const text of [p.ink, p['ink-2'], p.accent]) {
        expect(contrast(text, background), `${text} на ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const background of [p.bg, p.surface]) {
      for (const text of [p.danger, p.success]) {
        expect(contrast(text, background), `${text} на ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const background of [p.bg, p.surface, p['surface-2']]) {
      expect(contrast(p.field, background), `рамка поля на ${background}`).toBeGreaterThanOrEqual(
        3,
      );
    }
    expect(contrast(p['on-accent'], p.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('palettes.css совпадает с палитрами в коде', async () => {
    await expect(renderPalettesCss()).toMatchFileSnapshot('../../../apps/web/app/palettes.css');
  });
});
