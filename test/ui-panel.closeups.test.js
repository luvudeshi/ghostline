import { describe, expect, it } from 'vitest';
import { cropRect, fitCrop, roleTagHitsMark, wholeCrop } from '../static/panel/src/lib/closeups.js';

describe('panel close-up geometry', () => {
  it('fitCrop fills the pair shape, trimming the crop around its box', () => {
    const img = { width: 300, height: 400 };
    // A portrait crop in a square tile: the height is trimmed, the box is kept whole and moves with the trim.
    const c = fitCrop(img, { x1: 0.5, y1: 0.25, x2: 1, y2: 0.5 }, 1);
    expect(c).toMatchObject({ w: 300, h: 300, x: 0, y: 0 });
    expect(c.box).toEqual({ x1: 150, y1: 100, x2: 300, y2: 200 });
    // A box low in the crop: the window slides down to it (and stops at the crop's edge).
    const low = fitCrop(img, { x1: 0.2, y1: 0.8, x2: 0.4, y2: 0.95 }, 1);
    expect(low).toMatchObject({ w: 300, h: 300, x: 0, y: 100 });
    expect(low.box.y2).toBeLessThanOrEqual(low.h);
    // A box in the middle of a wide crop: the trim is centred on it.
    const mid = fitCrop({ width: 800, height: 400 }, { x1: 0.3, y1: 0.2, x2: 0.4, y2: 0.6 }, 1);
    expect(mid).toMatchObject({ w: 400, h: 400, x: 80, y: 0 });
    // Two crops of different shapes get the same tile shape and neither shows anything outside the photo.
    const a = fitCrop({ width: 384, height: 200 }, null, 0.75);
    const b = fitCrop({ width: 300, height: 384 }, null, 0.75);
    for (const [r, src] of [[a, { width: 384, height: 200 }], [b, { width: 300, height: 384 }]]) {
      expect(r.w / r.h).toBeCloseTo(0.75);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(src.width + 1e-9);
      expect(r.y + r.h).toBeLessThanOrEqual(src.height + 1e-9);
    }
    expect(a.box).toBeNull();
  });

  it('fitCrop widens the window only as far as a mark too big for the trim needs', () => {
    // The box spans 90% of a wide crop's width: trimmed to a square it would be cut, so the window keeps the
    // whole box and letterboxes the height instead.
    const img = { width: 800, height: 400 };
    const c = fitCrop(img, { x1: 0.05, y1: 0.1, x2: 0.95, y2: 0.9 }, 1);
    expect(c.w / c.h).toBeCloseTo(1);
    expect(c.box.x1).toBeGreaterThanOrEqual(0);
    expect(c.box.x2).toBeLessThanOrEqual(c.w);
    expect(c.y).toBeLessThan(0);
    expect(c.w).toBeLessThanOrEqual(img.width);
  });

  it('cropRect keeps a forced shape even where the photo edge cuts the crop', () => {
    const space = { width: 1024, height: 768 };
    // A tall box: the padded crop is taller than the photo, so its height is cut to 768.
    const r = cropRect({ x1: 260, y1: 270, x2: 600, y2: 725 }, space, space, { aspect: 1.2 });
    expect(r.w / r.h).toBeCloseTo(1.2);
    const free = cropRect({ x1: 260, y1: 270, x2: 600, y2: 725 }, space, space);
    expect(free.h).toBe(768);
  });

  it('roleTagHitsMark only when the mark corner sits under the tag', () => {
    const crop = { w: 100, h: 100 };
    const size = { width: 238, height: 238 };
    expect(roleTagHitsMark('before', { x1: 10, y1: 8, x2: 90, y2: 90 }, crop, size)).toBe(true);
    expect(roleTagHitsMark('after', { x1: 10, y1: 8, x2: 90, y2: 90 }, crop, size)).toBe(true);
    // Lower down the tile, clear of the tag band.
    expect(roleTagHitsMark('before', { x1: 10, y1: 30, x2: 90, y2: 90 }, crop, size)).toBe(false);
    // Near the top, but the corner on the tag's side is far from it.
    expect(roleTagHitsMark('before', { x1: 50, y1: 5, x2: 60, y2: 20 }, crop, size)).toBe(false);
    expect(roleTagHitsMark('after', { x1: 10, y1: 5, x2: 40, y2: 20 }, crop, size)).toBe(false);
    expect(roleTagHitsMark('after', null, crop, size)).toBe(false);
    expect(roleTagHitsMark('after', { x1: 10, y1: 5, x2: 90, y2: 20 }, crop, { width: 0, height: 0 })).toBe(false);
  });
  // Saatvik538's regression hunt (part 2): a malformed reportedBox from the server gave NaN geometry, and a
  // missing crop image threw. Now there is no crop, and ComparedCrops shows the whole crop unmarked.
  it('fitCrop gives null for a box without four finite coordinates or a missing image, never NaN', () => {
    const img = { width: 300, height: 400 };
    for (const box of [{}, { x1: 0.1, y1: 0.2 }, { x1: 0.1, y1: 0.2, x2: NaN, y2: 0.5 }, { x1: '0.1', y1: 0.2, x2: 0.4, y2: 0.5 }, { x1: 0, y1: 0, x2: Infinity, y2: 1 }]) {
      expect(fitCrop(img, box, 1)).toBeNull();
    }
    expect(() => fitCrop(null, { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }, 1)).not.toThrow();
    expect(fitCrop(null, { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }, 1)).toBeNull();
    expect(fitCrop(undefined, null, 1)).toBeNull();
    expect(fitCrop({ width: 0, height: 400 }, null, 1)).toBeNull();
    expect(fitCrop({}, null, 1)).toBeNull();
    // No box at all is still fine: a centred crop without a mark.
    expect(fitCrop(img, null, 1)).toMatchObject({ w: 300, h: 300, box: null });
    expect(fitCrop(img, undefined, 1)).toMatchObject({ w: 300, h: 300, box: null });
  });

  it('wholeCrop is the uncropped image without a mark, or null without a size', () => {
    expect(wholeCrop({ width: 300, height: 400 })).toEqual({ x: 0, y: 0, w: 300, h: 400, box: null });
    expect(wholeCrop(null)).toBeNull();
    expect(wholeCrop({ width: NaN, height: 400 })).toBeNull();
    // The fallback the close-up pair takes for a malformed box.
    const img = { width: 300, height: 400 };
    const crop = fitCrop(img, { x1: null, y1: 0.2, x2: 0.4, y2: 0.5 }, 1) || wholeCrop(img);
    expect(crop).toEqual({ x: 0, y: 0, w: 300, h: 400, box: null });
    for (const v of [crop.x, crop.y, crop.w, crop.h]) expect(Number.isFinite(v)).toBe(true);
  });
});
