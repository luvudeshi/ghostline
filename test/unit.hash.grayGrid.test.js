import { describe, it, expect } from 'vitest';
import { grayGrid } from '../src/pipeline/hash.js';

/** RGBA bitmap filled by fn(x, y) -> [r, g, b, a]. */
function bitmap(width, height, fn) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(fn(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

describe('grayGrid', () => {
  it('returns a 9x8 grid by default', () => {
    const g = grayGrid(bitmap(18, 16, () => [0, 0, 0, 255]));
    expect(g).toBeInstanceOf(Float64Array);
    expect(g).toHaveLength(72);
    expect([...g].every((v) => v === 0)).toBe(true);
  });

  it('maps opaque white to 255', () => {
    const g = grayGrid(bitmap(9, 8, () => [255, 255, 255, 255]));
    expect([...g].every((v) => v === 255)).toBe(true);
  });

  it('uses BT.601 luma weights, rounded to 1/100', () => {
    expect(grayGrid(bitmap(1, 1, () => [255, 0, 0, 255]), 1, 1)[0]).toBe(76.24);
    expect(grayGrid(bitmap(1, 1, () => [0, 255, 0, 255]), 1, 1)[0]).toBe(149.69);
    expect(grayGrid(bitmap(1, 1, () => [0, 0, 255, 255]), 1, 1)[0]).toBe(29.07);
  });

  it('composites transparent pixels onto white', () => {
    expect(grayGrid(bitmap(1, 1, () => [0, 0, 0, 0]), 1, 1)[0]).toBe(255);
  });

  it('averages every pixel that falls in a cell', () => {
    const g = grayGrid(bitmap(2, 1, (x) => (x === 0 ? [0, 0, 0, 255] : [200, 200, 200, 255])), 1, 1);
    expect(g[0]).toBe(100);
  });

  it('keeps left and right halves in their own cells', () => {
    const g = grayGrid(bitmap(4, 2, (x) => (x < 2 ? [0, 0, 0, 255] : [255, 255, 255, 255])), 2, 1);
    expect([...g]).toEqual([0, 255]);
  });

  it('leaves cells with no pixels at 0 when the image is smaller than the grid', () => {
    const g = grayGrid(bitmap(1, 1, () => [255, 255, 255, 255]), 3, 1);
    expect([...g]).toEqual([0, 255, 0]);
  });
});
