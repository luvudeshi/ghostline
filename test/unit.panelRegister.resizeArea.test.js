import { describe, it, expect } from 'vitest';
import { resizeArea } from '../static/panel/src/lib/register.js';

const close = (got, want) => {
  expect(got.length).toBe(want.length);
  want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 5));
};

describe('resizeArea (static/panel/src/lib/register.js)', () => {
  it('returns a Float32Array of the new size', () => {
    const out = resizeArea(new Float32Array(12), 4, 3, 2, 5);
    expect(out).toBeInstanceOf(Float32Array);
    expect(out.length).toBe(10);
  });

  it('keeps the values when the size does not change', () => {
    close(resizeArea(Float32Array.from([1, 2, 3, 4, 5, 6]), 3, 2, 3, 2), [1, 2, 3, 4, 5, 6]);
  });

  it('averages 2x2 blocks when halving each side', () => {
    const src = Float32Array.from([
      0, 2, 10, 10,
      4, 6, 20, 30,
      1, 1, 0, 0,
      1, 1, 0, 8,
    ]);
    close(resizeArea(src, 4, 4, 2, 2), [3, 17.5, 1, 2]);
  });

  it('weights partly covered pixels by their share in a 3 to 2 row', () => {
    close(resizeArea(Float32Array.from([0, 3, 6]), 3, 1, 2, 1), [1, 5]);
  });

  it('repeats pixels when doubling the size', () => {
    close(resizeArea(Float32Array.from([2, 8]), 2, 1, 4, 1), [2, 2, 8, 8]);
  });

  it('keeps a flat image flat at any size', () => {
    const out = resizeArea(new Float32Array(35).fill(7), 7, 5, 3, 4);
    close(out, new Array(12).fill(7));
  });
});
