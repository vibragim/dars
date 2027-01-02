import { describe, expect, it } from 'vitest';
import { cropTo } from './cover-image';

describe('обложка 16:9', () => {
  it('берёт середину и не искажает стороны', () => {
    expect(cropTo(1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(cropTo(1080, 1080)).toEqual({ x: 0, y: 236.25, w: 1080, h: 607.5 });
    const wide = cropTo(4000, 900);
    expect(wide).toEqual({ x: 1200, y: 0, w: 1600, h: 900 });
  });
});
