import { describe, expect, it } from 'vitest';
import { applyTransform, commonView, cssView, invertTransform, viewPoint } from '../static/shared/register.js';

const deg = (d) => (d * Math.PI) / 180;
const A = 4 / 3;

/** Every corner of the crop (fractions of the before frame) lies inside the moved after photo. */
function insideAfter(t, view, beforeAspect = A, afterAspect = A) {
  const inv = invertTransform(t);
  const hb = 1 / beforeAspect;
  const ha = 1 / afterAspect;
  for (const [fx, fy] of [
    [view.x, view.y],
    [view.x + view.w, view.y],
    [view.x, view.y + view.h],
    [view.x + view.w, view.y + view.h],
  ]) {
    const [u, v] = applyTransform(inv, fx - 0.5, fy * hb - hb / 2);
    if (Math.abs(u) > 0.5 + 1e-3 || Math.abs(v) > ha / 2 + 1e-3) return false;
  }
  return true;
}

describe('commonView: the shared crop of a lined-up pair (issue #32)', () => {
  it('needs no crop when the after photo covers the whole before frame', () => {
    expect(commonView({ scale: 1, rotation: 0, tx: 0, ty: 0 }, A, A)).toBeNull();
    expect(commonView({ scale: 1.15, rotation: 0, tx: 0.02, ty: 0 }, A, A)).toBeNull(); // taken from further back
  });

  it('a close-up (scale < 1) crops to the after photo footprint, in the before photo shape', () => {
    const t = { scale: 0.77, rotation: deg(-1.2), tx: -0.013, ty: -0.047 };
    const v = commonView(t, A, A);
    expect(v.w).toBe(v.h);
    expect(v.w).toBeGreaterThan(0.7);
    expect(v.w).toBeLessThan(0.77);
    expect(v.zoom).toBeCloseTo(1 / v.w, 4);
    expect(v.x).toBeGreaterThanOrEqual(0);
    expect(v.y).toBeGreaterThanOrEqual(0);
    expect(v.x + v.w).toBeLessThanOrEqual(1 + 1e-6);
    expect(v.y + v.h).toBeLessThanOrEqual(1 + 1e-6);
    expect(insideAfter(t, v)).toBe(true);
  });

  it('a sideways step crops off the side the after photo does not show', () => {
    const t = { scale: 1, rotation: 0, tx: 0.1, ty: 0 };
    const v = commonView(t, A, A);
    expect(v.x).toBeCloseTo(0.1, 2);
    expect(v.w).toBeCloseTo(0.9, 2);
    expect(insideAfter(t, v)).toBe(true);
  });

  it('works when the after photo has another shape', () => {
    const t = { scale: 1, rotation: 0, tx: 0, ty: 0 };
    // A taller after photo of the same width covers the whole 4:3 before frame.
    expect(commonView(t, A, 3 / 4)).toBeNull();
    // A 16:9 after photo covers only 75% of the 4:3 frame's height: the crop keeps 4:3 and fits inside it.
    const v = commonView(t, A, 16 / 9);
    expect(v.h).toBeCloseTo(0.75, 2);
    expect(insideAfter(t, v, A, 16 / 9)).toBe(true);
  });

  it('refuses to zoom into a sliver', () => {
    expect(commonView({ scale: 0.4, rotation: 0, tx: 0, ty: 0 }, A, A)).toBeNull();
    expect(commonView(null, A, A)).toBeNull();
  });

  it('viewPoint and cssView agree: the crop corner lands on the frame corner', () => {
    const v = { x: 0.1, y: 0.05, w: 0.8, h: 0.8 };
    expect(viewPoint(v, 0.1, 0.05)).toEqual([0, 0]);
    const [x, y] = viewPoint(v, 0.9, 0.85);
    expect(x).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(1, 6);
    expect(cssView(v)).toBe('scale(1.25) translate(-10%, -5%)');
    expect(cssView(null)).toBe('none');
  });
});
