/**
 * Deterministic synthetic "site photos" for the e2e suite, generated with jimp.
 *
 *   scene(seed)                    a seeded scene of large coloured panels (distinct dHash per seed)
 *   scene(seed, { crack: true })   the same scene with a thick dark diagonal "crack" (the defect)
 *   variants: before = crack, after-fixed = no crack, after-broken = crack (re-shot, re-encoded),
 *             wrong-scene = another seed, identical-reuse = the before bytes re-uploaded.
 *
 * The fake Claude (fakes/claude.js) inspects real pixels: dark pixels (luma < DARK_LUMA) are the
 * crack, so the crop/box round-trip through src/pipeline/image.js is exercised for real.
 */
import { Jimp, JimpMime } from 'jimp';
import { buildExifSegment, insertExif } from '../../../static/panel/src/lib/jpeg.js';

export const W = 640;
export const H = 480;
/** Pixels darker than this (BT.601 luma) are "crack". Scene panels are always much lighter. */
export const DARK_LUMA = 60;

function prng(seed) {
  let s = (Number(seed) * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function fill(data, x0, y0, w, h, [r, g, b]) {
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
      const i = (y * W + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
}

/** Light colour (luma well above DARK_LUMA, and well above JPEG ringing around the crack). */
function lightColour(rand) {
  return [90 + Math.floor(rand() * 165), 90 + Math.floor(rand() * 165), 90 + Math.floor(rand() * 165)];
}

/** Where the crack goes for a seed (in W x H pixels). */
export function crackBox(seed) {
  const rand = prng(seed * 7 + 3);
  const x1 = 160 + Math.floor(rand() * 160);
  const y1 = 120 + Math.floor(rand() * 120);
  return { x1, y1, x2: x1 + 150, y2: y1 + 110 };
}

/**
 * @param {number} seed
 * @param {{crack?: boolean, quality?: number, shift?: number}} [opts]
 * @returns {Promise<Buffer>} JPEG bytes with a capture time of now (a phone photo; one with no capture time never passes, #490)
 */
export async function scene(seed, { crack = false, quality = 90, shift = 0, dy = 0, light = 0, takenAt = new Date() } = {}) {
  const img = new Jimp({ width: W, height: H, color: 0xffffffff });
  const data = img.bitmap.data;
  const rand = prng(seed);
  fill(data, 0, 0, W, H, lightColour(rand));
  // Seeded panels of random size/colour/position: each seed gets a distinct layout (and dHash).
  for (let k = 0; k < 9; k++) {
    const w = 80 + Math.floor(rand() * 220);
    const h = 60 + Math.floor(rand() * 180);
    const x = Math.floor(rand() * (W - w));
    const y = Math.floor(rand() * (H - h));
    fill(data, x + shift, y + dy, w, h, lightColour(rand));
  }
  if (crack) {
    const b = crackBox(seed);
    const steps = 400;
    for (let t = 0; t <= steps; t++) {
      const x = Math.round(b.x1 + ((b.x2 - b.x1) * t) / steps) + shift;
      // A jagged diagonal: thick enough to change the dHash, inside crackBox.
      const jag = Math.round(Math.sin(t / 9) * 10);
      const y = Math.round(b.y1 + 12 + ((b.y2 - b.y1 - 24) * t) / steps) + jag + dy;
      fill(data, x - 7, y - 7, 14, 14, [18, 14, 12]);
    }
  }
  if (light) {
    // Different time of day: a horizontal lighting gradient (a re-shot photo is never pixel-identical).
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const f = 1 + light * ((x / W) - 0.5) + light * 0.5 * ((y / H) - 0.5);
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, Math.round(data[i + c] * f)));
      }
    }
  }
  const jpeg = await img.getBuffer(JimpMime.jpeg, { quality });
  return Buffer.from(insertExif(new Uint8Array(jpeg), buildExifSegment({ capturedAt: takenAt })));
}

/** Photo set for one work item. */
export async function photoSet(seed) {
  return {
    // Taken 2 hours ago, so every after photo of the set is later than it, however the test orders its uploads.
    before: await scene(seed, { crack: true, takenAt: new Date(Date.now() - 2 * 3600e3) }),
    // The technician re-shoots from a slightly different spot, in different light.
    afterFixed: await scene(seed, { crack: false, quality: 85, shift: 18, dy: 10, light: 0.35 }),
    afterBroken: await scene(seed, { crack: true, quality: 80, shift: 18, dy: 10, light: 0.35 }),
    wrongScene: await scene(seed + 1000, { crack: false }),
  };
}

/** Decode any image buffer into a jimp bitmap. */
export async function decodeBitmap(buffer) {
  const img = await Jimp.fromBuffer(Buffer.from(buffer));
  return img.bitmap;
}

const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** Bounding box + ratio of crack-dark pixels in a bitmap. */
export function darkRegion(bitmap, threshold = DARK_LUMA) {
  const { width, height, data } = bitmap;
  let n = 0;
  let x1 = width;
  let y1 = height;
  let x2 = -1;
  let y2 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (luma(data, (y * width + x) * 4) < threshold) {
        n++;
        if (x < x1) x1 = x;
        if (y < y1) y1 = y;
        if (x > x2) x2 = x;
        if (y > y2) y2 = y;
      }
    }
  }
  return { ratio: n / (width * height), count: n, box: n ? { x1, y1, x2: x2 + 1, y2: y2 + 1 } : null };
}

/** Coarse 16x12 luma grid of a bitmap, ignoring crack pixels (used for same-place similarity). */
export function coarseGrid(bitmap, gw = 16, gh = 12) {
  const { width, height, data } = bitmap;
  const sums = new Float64Array(gw * gh);
  const n = new Float64Array(gw * gh);
  for (let y = 0; y < height; y++) {
    const cy = Math.min(gh - 1, Math.floor((y * gh) / height));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const l = luma(data, i);
      if (l < DARK_LUMA) continue;
      const c = cy * gw + Math.min(gw - 1, Math.floor((x * gw) / width));
      sums[c] += l;
      n[c] += 1;
    }
  }
  return Array.from(sums, (s, i) => (n[i] ? s / n[i] : null));
}

/**
 * Coarse chromaticity grid (r/(r+g+b), g/(r+g+b)) of a bitmap, ignoring crack pixels. Chromaticity is
 * invariant to the lighting changes between a before photo and a re-shot after photo, so it makes a
 * cheap "same place?" signal for the fake vision model.
 */
export function chromaGrid(bitmap, gw = 8, gh = 6) {
  const { width, height, data } = bitmap;
  const r = new Float64Array(gw * gh);
  const g = new Float64Array(gw * gh);
  const n = new Float64Array(gw * gh);
  for (let y = 0; y < height; y++) {
    const cy = Math.min(gh - 1, Math.floor((y * gh) / height));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (luma(data, i) < DARK_LUMA) continue;
      const sum = data[i] + data[i + 1] + data[i + 2] || 1;
      const c = cy * gw + Math.min(gw - 1, Math.floor((x * gw) / width));
      r[c] += data[i] / sum;
      g[c] += data[i + 1] / sum;
      n[c] += 1;
    }
  }
  return Array.from(n, (k, i) => (k ? [r[i] / k, g[i] / k] : null));
}

/** Mean chromaticity distance (x100) between two chroma grids. */
export function chromaDistance(a, b) {
  let total = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!a[i] || !b[i]) continue;
    total += Math.abs(a[i][0] - b[i][0]) + Math.abs(a[i][1] - b[i][1]);
    k++;
  }
  return k ? (100 * total) / k : 100;
}

/** Mean absolute luma difference between two coarse grids (cells missing in either are skipped). */
export function gridDistance(a, b) {
  let total = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] == null || b[i] == null) continue;
    total += Math.abs(a[i] - b[i]);
    k++;
  }
  return k ? total / k : 255;
}

/**
 * Seeds whose photos (all variants) are pairwise > 12 dHash bits apart across seeds and whose
 * before/after variants differ by > 7 bits (so a genuine re-shot fix is never "identical"), checked
 * with src/pipeline/hash.js on normalized images. Use distinct seeds for issues in one project.
 */
export const SAFE_SEEDS = [1, 2, 4, 6, 10, 13, 15, 16, 17, 18, 22, 24, 25, 27, 28, 29, 35, 36, 38, 39, 44, 45, 46, 47, 48, 50, 51, 52, 54, 57, 64, 67, 69, 71, 72, 77, 78, 85, 90, 93, 97, 100, 109, 112, 114];
