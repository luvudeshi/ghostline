import { describe, it, expect } from 'vitest';
import { Jimp, JimpMime } from 'jimp';
import { dhash, hamming, dhashBitmap } from '../src/pipeline/hash.js';
import { THRESHOLDS } from '../src/contracts.js';

/** A "scene": horizontal gradient with a dark rectangle at (rx, ry). */
function scene({ w = 320, h = 240, rx = 100, ry = 80, rw = 80, rh = 60, flip = false, seed = 0 } = {}) {
  const img = new Jimp({ width: w, height: h, color: 0xffffffff });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = Math.round((flip ? w - x : x) / w * 200 + 30 + ((x * 7 + y * 13 + seed) % 5));
      if (x >= rx && x < rx + rw && y >= ry && y < ry + rh) v = 15;
      const c = ((v << 24) | (v << 16) | ((255 - v) << 8) | 0xff) >>> 0;
      img.setPixelColor(c, x, y);
    }
  }
  return img;
}

describe('dhash', () => {
  it('returns 16 lowercase hex chars', async () => {
    const h = await dhash(await scene().getBuffer(JimpMime.png));
    expect(h).toMatch(/^[0-9a-f]{16}$/);
  });

  it('is stable across JPEG re-encoding and resizing (same photo => identical)', async () => {
    const base = scene();
    const png = await base.getBuffer(JimpMime.png);
    const jpegLow = await base.getBuffer(JimpMime.jpeg, { quality: 40 });
    const small = scene().resize({ w: 160, h: 120 });
    const big = scene({ w: 1280, h: 960, rx: 400, ry: 320, rw: 320, rh: 240 });
    const h0 = await dhash(png);
    expect(hamming(h0, await dhash(jpegLow))).toBeLessThanOrEqual(THRESHOLDS.DHASH_IDENTICAL);
    expect(hamming(h0, await dhash(await small.getBuffer(JimpMime.jpeg)))).toBeLessThanOrEqual(THRESHOLDS.DHASH_IDENTICAL);
    expect(hamming(h0, await dhash(await big.getBuffer(JimpMime.jpeg)))).toBeLessThanOrEqual(THRESHOLDS.DHASH_IDENTICAL);
  });

  it('separates different scenes (mirrored gradient, moved object)', async () => {
    const h0 = await dhash(await scene().getBuffer(JimpMime.png));
    const mirrored = await dhash(await scene({ flip: true }).getBuffer(JimpMime.png));
    const moved = await dhash(await scene({ rx: 220, ry: 160 }).getBuffer(JimpMime.png));
    expect(hamming(h0, mirrored)).toBeGreaterThan(THRESHOLDS.DHASH_REUSED);
    expect(hamming(h0, moved)).toBeGreaterThan(THRESHOLDS.DHASH_IDENTICAL);
  });

  it('solid images hash to all zeros (no gradients)', async () => {
    const solid = new Jimp({ width: 50, height: 50, color: 0x808080ff });
    expect(await dhash(await solid.getBuffer(JimpMime.png))).toBe('0000000000000000');
  });

  it('dhashBitmap encodes left>right gradients row-major, MSB first', () => {
    // 9x8 bitmap: each row decreasing left->right => all bits 1.
    const w = 9;
    const h = 8;
    const data = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 250 - x * 20;
        data[i + 3] = 255;
      }
    expect(dhashBitmap({ width: w, height: h, data })).toBe('ffffffffffffffff');
  });

  it('rejects undecodable input', async () => {
    await expect(dhash(Buffer.from('nope'))).rejects.toThrow();
  });
});

describe('hamming', () => {
  it('counts differing bits', () => {
    expect(hamming('0000000000000000', '0000000000000000')).toBe(0);
    expect(hamming('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hamming('0000000000000001', '0000000000000003')).toBe(1);
    expect(hamming('F0F0F0F0F0F0F0F0', 'f0f0f0f0f0f0f0f0')).toBe(0);
  });
  it('treats invalid hashes as maximally different', () => {
    expect(hamming(null, '0000000000000000')).toBe(64);
    expect(hamming('xyz', '0000000000000000')).toBe(64);
    expect(hamming('000', '000')).toBe(64);
  });
});
