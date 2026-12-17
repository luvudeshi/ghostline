/**
 * Photo preparation for the live check.
 *
 * Every run uploads the same sample pair, and Ghostline indexes every verified photo per project:
 * from the second run on, the pass item's after photo would be "already attached to another work
 * item" (a hard FAIL, the reused-photo check working as designed). So each run uploads a VARIANT:
 * the same random crop (82-94 % of the frame) applied to before AND after, re-encoded, with the
 * sample's EXIF block spliced back in. The pair still shows the same place and the same repair,
 * but its dHash is far from the sample's and from earlier runs' (remembered in .history.json).
 * Capture times are then stamped with static/audit/src/lib/samplePlan.js stampCaptureTime.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp, JimpMime } from 'jimp';
import { dhash, hamming } from '../../src/pipeline/hash.js';
import { stampCaptureTime, BEFORE_CAPTURE_LEAD_MS } from '../../static/audit/src/lib/samplePlan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const SAMPLE_DIR = path.join(REPO_ROOT, 'static', 'audit', 'public');
export const SAMPLE_MANIFEST = path.join(SAMPLE_DIR, 'sample', 'manifest.json');
export const HISTORY_FILE = path.join(HERE, '.history.json');
/** Min dHash distance of a variant's after photo from the sample and from earlier runs (reuse flag fires at <= 8). */
export const MIN_DISTANCE = 14;
const MAX_HISTORY = 60;

export { stampCaptureTime, BEFORE_CAPTURE_LEAD_MS, hamming };

/** Absolute path of a manifest photo path ("sample/live-01/before.jpg"). */
export const samplePath = (rel) => path.join(SAMPLE_DIR, rel);

// ---------------------------------------------------------------------------
// JPEG segment surgery (pure)
// ---------------------------------------------------------------------------

/** The APP1 "Exif" segment (marker included) of a JPEG, or null. */
export function extractExifSegment(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xda || len < 2) break;
    if (marker === 0xe1 && len > 8 && String.fromCharCode(...b.subarray(p + 4, p + 10)) === 'Exif\0\0') return b.slice(p, p + 2 + len);
    p += 2 + len;
  }
  return null;
}

/** `jpeg` with any Exif APP1 removed and `exif` (a full APP1 segment) inserted right after SOI. */
export function withExifSegment(jpeg, exif) {
  const b = jpeg instanceof Uint8Array ? jpeg : new Uint8Array(jpeg);
  if (!exif || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep = [];
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xda || len < 2) break;
    const isExif = marker === 0xe1 && String.fromCharCode(...b.subarray(p + 4, p + 10)) === 'Exif\0\0';
    if (!isExif) keep.push(b.subarray(p, p + 2 + len));
    p += 2 + len;
  }
  const rest = b.subarray(p);
  const out = new Uint8Array(2 + exif.length + keep.reduce((n, s) => n + s.length, 0) + rest.length);
  out.set([0xff, 0xd8], 0);
  let o = 2;
  for (const s of [exif, ...keep, rest]) {
    out.set(s, o);
    o += s.length;
  }
  return out;
}

/** Deterministic PRNG (mulberry32) so a seed reproduces a variant. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Relative crop {x, y, w, h} (fractions of the frame): 82-94 % wide/high, random position. */
export function cropRect(rand) {
  const w = 0.82 + rand() * 0.12;
  const h = 0.82 + rand() * 0.12;
  return { x: rand() * (1 - w), y: rand() * (1 - h), w, h };
}

/** The relative rect in pixels, clamped to the image. */
export function pixelRect(rect, width, height) {
  const x = Math.max(0, Math.min(width - 1, Math.round(rect.x * width)));
  const y = Math.max(0, Math.min(height - 1, Math.round(rect.y * height)));
  return { x, y, w: Math.max(1, Math.min(width - x, Math.round(rect.w * width))), h: Math.max(1, Math.min(height - y, Math.round(rect.h * height))) };
}

// ---------------------------------------------------------------------------
// Variants (jimp)
// ---------------------------------------------------------------------------

async function cropJpeg(bytes, rect) {
  const img = await Jimp.fromBuffer(Buffer.from(bytes));
  const r = pixelRect(rect, img.bitmap.width, img.bitmap.height);
  img.crop({ x: r.x, y: r.y, w: r.w, h: r.h });
  const out = await img.getBuffer(JimpMime.jpeg, { quality: 90 });
  return withExifSegment(new Uint8Array(out), extractExifSegment(bytes));
}

/**
 * A before/after pair whose after photo is at least MIN_DISTANCE dHash bits from the original
 * after photo and from every hash in `avoid`. Tries up to `tries` seeds.
 * @returns {Promise<{before:Uint8Array, after:Uint8Array, afterHash:string, distance:number, seed:number, rect:object}>}
 */
export async function makeVariantPair(beforeBytes, afterBytes, { seed = Date.now(), avoid = [], tries = 10 } = {}) {
  const original = await dhash(Buffer.from(afterBytes));
  let best = null;
  for (let i = 0; i < tries; i++) {
    const s = (seed + i * 7919) >>> 0;
    const rect = cropRect(rng(s));
    const after = await cropJpeg(afterBytes, rect);
    const afterHash = await dhash(Buffer.from(after));
    const distance = Math.min(hamming(afterHash, original), ...avoid.map((h) => hamming(afterHash, h)));
    if (!best || distance > best.distance) best = { after, afterHash, distance, seed: s, rect };
    if (distance >= MIN_DISTANCE) break;
  }
  const before = await cropJpeg(beforeBytes, best.rect);
  return { before, ...best };
}

/** Loads the sample pair and returns upload-ready bytes (variant unless disabled). */
export async function preparePair(item, { variant = true, seed, avoid = [] } = {}) {
  const [b, a] = await Promise.all([readFile(samplePath(item.beforePath)), readFile(samplePath(item.afterPath))]);
  if (!variant) return { before: new Uint8Array(b), after: new Uint8Array(a), afterHash: await dhash(a), distance: 0, seed: null, rect: null };
  return makeVariantPair(new Uint8Array(b), new Uint8Array(a), { seed, avoid });
}

export async function loadHistory(file = HISTORY_FILE) {
  try {
    const j = JSON.parse(await readFile(file, 'utf8'));
    return Array.isArray(j.afterHashes) ? j.afterHashes.filter((h) => /^[0-9a-f]{16}$/.test(h)) : [];
  } catch {
    return [];
  }
}

export async function saveHistory(hashes, file = HISTORY_FILE) {
  const uniq = [...new Set(hashes)].slice(-MAX_HISTORY);
  await writeFile(file, JSON.stringify({ note: 'dHashes of after photos uploaded by earlier live-check runs', afterHashes: uniq }, null, 2) + '\n');
}
