/**
 * Perceptual difference hash (dHash) for duplicate / reused-photo detection.
 *
 * The image is decoded with jimp (EXIF orientation applied), reduced to a 9x8 grid of
 * grayscale cells by *area averaging* (every source pixel contributes, so the hash is stable
 * across re-encodes, resizes and mild compression), and each row's 8 left-to-right gradients
 * become 64 bits -> 16 hex chars.
 */
import { Jimp } from 'jimp';

const GRID_W = 9;
const GRID_H = 8;
/** Decode-time downscale keeps averaging cheap on 12 MP phone photos without changing the hash materially. */
const PREP_MAX_EDGE = 512;

/** ITU-R BT.601 luma; transparent pixels are composited onto white. */
function luma(data, i) {
  const a = data[i + 3] / 255;
  const r = data[i] * a + 255 * (1 - a);
  const g = data[i + 1] * a + 255 * (1 - a);
  const b = data[i + 2] * a + 255 * (1 - a);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Area-averaged grayscale grid (gw x gh) of an RGBA bitmap. Exported for tests. */
export function grayGrid(bitmap, gw = GRID_W, gh = GRID_H) {
  const { width, height, data } = bitmap;
  const sums = new Float64Array(gw * gh);
  const weights = new Float64Array(gw * gh);
  for (let y = 0; y < height; y++) {
    // Pixel y covers [y, y+1) in source; map to fractional cell rows.
    const cy = Math.min(gh - 1, Math.floor(((y + 0.5) * gh) / height));
    for (let x = 0; x < width; x++) {
      const cx = Math.min(gw - 1, Math.floor(((x + 0.5) * gw) / width));
      const c = cy * gw + cx;
      sums[c] += luma(data, (y * width + x) * 4);
      weights[c] += 1;
    }
  }
  const out = new Float64Array(gw * gh);
  // Round to 1/100 grey level so float noise in flat regions can't flip bits.
  for (let i = 0; i < out.length; i++) out[i] = weights[i] ? Math.round((sums[i] / weights[i]) * 100) / 100 : 0;
  return out;
}

/** 64-bit dHash of a decoded RGBA bitmap ({width, height, data}). */
export function dhashBitmap(bitmap) {
  const grid = grayGrid(bitmap);
  let hex = '';
  let nibble = 0;
  let bits = 0;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W - 1; x++) {
      const left = grid[y * GRID_W + x];
      const right = grid[y * GRID_W + x + 1];
      nibble = (nibble << 1) | (left > right ? 1 : 0);
      if (++bits === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bits = 0;
      }
    }
  }
  return hex;
}

/**
 * @param {Buffer} buffer encoded image (JPEG/PNG/GIF/BMP/TIFF)
 * @returns {Promise<string>} 16 lowercase hex chars
 */
export async function dhash(buffer) {
  const image = await Jimp.fromBuffer(buffer);
  const { width, height } = image.bitmap;
  const edge = Math.max(width, height);
  if (edge > PREP_MAX_EDGE) {
    const s = PREP_MAX_EDGE / edge;
    image.resize({ w: Math.max(GRID_W, Math.round(width * s)), h: Math.max(GRID_H, Math.round(height * s)) });
  }
  return dhashBitmap(image.bitmap);
}

const POPCOUNT4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
const HEX16 = /^[0-9a-f]{16}$/i;

/**
 * Hamming distance between two 16-hex-char hashes. Invalid / missing hashes are treated as
 * maximally different (64) so they can never trigger a "same photo" decision.
 */
export function hamming(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || !HEX16.test(hexA) || !HEX16.test(hexB)) return 64;
  let d = 0;
  for (let i = 0; i < 16; i++) d += POPCOUNT4[parseInt(hexA[i], 16) ^ parseInt(hexB[i], 16)];
  return d;
}
