import { describe, it, expect } from 'vitest';
import {
  toGray,
  ncc,
  nccShifted,
  alignment,
  alignmentHint,
  sobel,
  edgeOverlay,
  percentile,
  ALIGN_W,
  ALIGN_H,
} from '../static/panel/src/lib/vision.js';
import { coverCrop, fitWithin, normalizeBox, boxToPercent } from '../static/panel/src/lib/geometry.js';

// Deterministic textured "scene" so NCC has structure to lock onto.
function scene(w, h, ox = 0, oy = 0) {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const X = x - ox;
      const Y = y - oy;
      g[y * w + x] =
        128 + 60 * Math.sin(X * 0.31) * Math.cos(Y * 0.23) + 40 * Math.sin((X + 2 * Y) * 0.11) + (X > 30 && Y > 20 ? 30 : 0);
    }
  }
  return g;
}

describe('ui-panel vision: grayscale + NCC', () => {
  it('converts RGBA to luminance', () => {
    const g = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3, 1);
    expect(g[0]).toBeCloseTo(255, 3);
    expect(g[1]).toBe(0);
    expect(g[2]).toBeCloseTo(76.245, 2);
  });

  it('identical images correlate at 1, inverted at -1, flat at 0', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    expect(ncc(a, a, ALIGN_W, ALIGN_H)).toBeCloseTo(1, 5);
    const inv = a.map((v) => 255 - v);
    expect(ncc(a, inv, ALIGN_W, ALIGN_H)).toBeCloseTo(-1, 5);
    expect(ncc(a, new Float32Array(ALIGN_W * ALIGN_H).fill(9), ALIGN_W, ALIGN_H)).toBe(0);
  });

  it('is invariant to brightness and contrast changes (lighting at the after visit)', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const b = a.map((v) => v * 0.6 + 40);
    expect(ncc(a, b, ALIGN_W, ALIGN_H)).toBeCloseTo(1, 5);
  });

  it('nccShifted finds the exact offset of a translated frame', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const b = scene(ALIGN_W, ALIGN_H, 4, 0); // scene content moved right by 4px
    expect(nccShifted(a, b, ALIGN_W, ALIGN_H, 4, 0)).toBeCloseTo(1, 4);
    expect(nccShifted(a, b, ALIGN_W, ALIGN_H, 0, 0)).toBeLessThan(0.9);
  });
});

describe('ui-panel vision: alignment + hint', () => {
  it('aligned frame scores high and says hold steady', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const r = alignment(a, a);
    expect(r.score).toBeCloseTo(1, 4);
    expect(r.dx).toBe(0);
    expect(r.dy).toBe(0);
    expect(alignmentHint(r)).toBe('Hold steady');
  });

  it('content shifted right/down -> pan right and tilt down', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const b = scene(ALIGN_W, ALIGN_H, 6, 4);
    const r = alignment(a, b);
    expect(r.dx).toBe(6);
    expect(r.dy).toBe(4);
    expect(r.best).toBeGreaterThan(r.score);
    expect(alignmentHint(r)).toBe('Pan right and tilt down');
  });

  it('content shifted left/up -> pan left and tilt up', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const b = scene(ALIGN_W, ALIGN_H, -6, -4);
    const r = alignment(a, b);
    expect(r.dx).toBe(-6);
    expect(r.dy).toBe(-4);
    expect(alignmentHint(r)).toBe('Pan left and tilt up');
  });

  it('unrelated frame gives a low score and a "find the spot" hint', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 255;
    const noise = new Float32Array(ALIGN_W * ALIGN_H).map(() => rnd());
    const r = alignment(a, noise);
    expect(r.score).toBeLessThan(0.25);
    expect(alignmentHint(r)).toBe('Find the spot shown by the ghost');
  });

  it('score is clamped to [0,1]', () => {
    const a = scene(ALIGN_W, ALIGN_H);
    const r = alignment(a, a.map((v) => 255 - v), ALIGN_W, ALIGN_H, { maxShift: 0 });
    expect(r.score).toBe(0);
    expect(alignmentHint(null)).toBeNull();
  });
});

describe('ui-panel vision: sobel edges', () => {
  it('detects a vertical step edge and nothing in flat areas', () => {
    const w = 10;
    const h = 6;
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 5; x < w; x += 1) g[y * w + x] = 200;
    const m = sobel(g, w, h);
    expect(m[2 * w + 2]).toBe(0);
    expect(m[2 * w + 4]).toBeGreaterThan(0);
    expect(m[2 * w + 5]).toBeGreaterThan(0);
    const rgba = edgeOverlay(m, w, h);
    expect(rgba.length).toBe(w * h * 4);
    expect(rgba[(2 * w + 2) * 4 + 3]).toBe(0); // flat => transparent
    expect(rgba[(2 * w + 5) * 4 + 3]).toBeGreaterThan(0); // edge => visible
  });

  it('percentile handles empty/flat input', () => {
    expect(percentile(new Float32Array(4), 0.9)).toBe(0);
    expect(percentile(Float32Array.from([1, 2, 3, 4]), 1)).toBeCloseTo(4, 3);
  });
});

describe('ui-panel geometry', () => {
  it('coverCrop matches object-fit: cover for wide and tall sources', () => {
    expect(coverCrop(1920, 1080, 4 / 3)).toEqual({ sx: 240, sy: 0, sw: 1440, sh: 1080 });
    expect(coverCrop(1080, 1920, 4 / 3)).toEqual({ sx: 0, sy: 555, sw: 1080, sh: 810 });
    expect(coverCrop(800, 600, 4 / 3)).toEqual({ sx: 0, sy: 0, sw: 800, sh: 600 });
  });

  it('fitWithin never upscales', () => {
    expect(fitWithin(4000, 3000, 1600)).toMatchObject({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600, 1600)).toMatchObject({ width: 800, height: 600, scale: 1 });
  });

  it('normalizeBox clamps, unswaps and rejects degenerate boxes', () => {
    expect(normalizeBox({ x1: 50, y1: 80, x2: -10, y2: 20 }, 100, 100)).toEqual({ x1: 0, y1: 20, x2: 50, y2: 80 });
    expect(normalizeBox({ x1: 5, y1: 5, x2: 5, y2: 50 }, 100, 100)).toBeNull();
    expect(normalizeBox({ x1: 'a', y1: 0, x2: 1, y2: 1 }, 100, 100)).toBeNull();
    expect(normalizeBox(null, 100, 100)).toBeNull();
  });

  it('boxToPercent scales boxes from the analysed size', () => {
    expect(boxToPercent({ x1: 100, y1: 50, x2: 300, y2: 150 }, { width: 400, height: 200 })).toEqual({
      left: 25,
      top: 25,
      width: 50,
      height: 50,
    });
    expect(boxToPercent({ x1: 1, y1: 1, x2: 2, y2: 2 }, null)).toBeNull();
  });
});
