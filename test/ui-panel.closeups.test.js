import { describe, expect, it } from 'vitest';
import { cropRect, fitCrop, roleTagHitsMark } from '../static/panel/src/lib/closeups.js';

describe('panel close-up geometry', () => {
  it('fitCrop letterboxes a stored crop into the pair shape and moves its box with it', () => {
    const img = { width: 300, height: 400 };
    const c = fitCrop(img, { x1: 0.5, y1: 0.25, x2: 1, y2: 0.5 }, 1);
    expect(c).toMatchObject({ w: 400, h: 400, x: -50, y: 0 });
    expect(c.box).toEqual({ x1: 200, y1: 100, x2: 350, y2: 200 });
    // Two crops of different shapes get the same tile shape, so the pair is the same height.
    const a = fitCrop({ width: 384, height: 200 }, null, 0.75);
    const b = fitCrop({ width: 300, height: 384 }, null, 0.75);
    expect(a.w / a.h).toBeCloseTo(0.75);
    expect(b.w / b.h).toBeCloseTo(0.75);
    expect(a.box).toBeNull();
  });

  it('fitCrop without an aspect shows the crop as it is', () => {
    expect(fitCrop({ width: 200, height: 100 }, null, null)).toEqual({ x: 0, y: 0, w: 200, h: 100, box: null });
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
});
