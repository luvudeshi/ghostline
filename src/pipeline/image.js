/**
 * Image utilities on jimp (pure JS, no native modules): normalisation for the model, defect
 * crops with a reversible coordinate mapping, box annotation and the evidence card.
 *
 * Text is drawn with a built-in 5x7 pixel font rather than jimp's BMFont loader: the bundled
 * fonts are loaded from file paths that do not survive Forge's bundler, and a pixel font is
 * crisp at any integer scale.
 */
import { Jimp, JimpMime } from 'jimp';
import { THRESHOLDS } from '../contracts.js';

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

/** RGBA as [r,g,b,a]. */
export const COLORS = {
  red: [220, 38, 38, 255],
  green: [22, 163, 74, 255],
  amber: [217, 119, 6, 255],
  white: [255, 255, 255, 255],
  ink: [23, 43, 77, 255], // Atlassian N800
  canvas: [244, 245, 247, 255], // N20
  muted: [94, 108, 132, 255], // N300
  frame: [223, 225, 230, 255], // N40
};

const VERDICT_COLOR = { pass: 'green', fail: 'red', uncertain: 'amber' };

const colorOf = (c) => (Array.isArray(c) ? c : COLORS[c] ?? COLORS.amber);

// ---------------------------------------------------------------------------
// Low-level pixel drawing (bitmap = {width, height, data: RGBA Buffer})
// ---------------------------------------------------------------------------

export function fillRect(bitmap, x, y, w, h, color) {
  const [r, g, b, a] = colorOf(color);
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(bitmap.width, Math.round(x + w));
  const y1 = Math.min(bitmap.height, Math.round(y + h));
  if (x1 <= x0 || y1 <= y0) return;
  const { data, width } = bitmap;
  const alpha = a / 255;
  for (let yy = y0; yy < y1; yy++) {
    let i = (yy * width + x0) * 4;
    for (let xx = x0; xx < x1; xx++, i += 4) {
      if (alpha >= 1) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      } else {
        data[i] = Math.round(r * alpha + data[i] * (1 - alpha));
        data[i + 1] = Math.round(g * alpha + data[i + 1] * (1 - alpha));
        data[i + 2] = Math.round(b * alpha + data[i + 2] * (1 - alpha));
        data[i + 3] = Math.max(data[i + 3], a);
      }
    }
  }
}

export function strokeRect(bitmap, x, y, w, h, color, thickness = 3) {
  const t = Math.max(1, Math.round(thickness));
  fillRect(bitmap, x, y, w, t, color);
  fillRect(bitmap, x, y + h - t, w, t, color);
  fillRect(bitmap, x, y, t, h, color);
  fillRect(bitmap, x + w - t, y, t, h, color);
}

// ---------------------------------------------------------------------------
// 5x7 pixel font
// ---------------------------------------------------------------------------

/* Each glyph: 7 rows of 5 bits, MSB = leftmost pixel. */
const GLYPHS = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  ' ': [0, 0, 0, 0, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12], ',': [0, 0, 0, 0, 12, 4, 8],
  ':': [0, 12, 12, 0, 12, 12, 0], ';': [0, 12, 12, 0, 12, 4, 8], '-': [0, 0, 0, 31, 0, 0, 0],
  '%': [24, 25, 2, 4, 8, 19, 3], '/': [1, 1, 2, 4, 8, 16, 16], '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8], '!': [4, 4, 4, 4, 4, 0, 4], '?': [14, 17, 1, 2, 4, 0, 4],
  "'": [4, 4, 8, 0, 0, 0, 0], '"': [10, 10, 10, 0, 0, 0, 0], '#': [10, 10, 31, 10, 31, 10, 10],
  '+': [0, 4, 4, 31, 4, 4, 0], '=': [0, 0, 31, 0, 31, 0, 0], '>': [8, 4, 2, 1, 2, 4, 8],
  '<': [2, 4, 8, 16, 8, 4, 2], _: [0, 0, 0, 0, 0, 0, 31], '&': [12, 18, 20, 8, 21, 18, 13],
  '*': [0, 4, 21, 14, 21, 4, 0], '[': [14, 8, 8, 8, 8, 8, 14], ']': [14, 2, 2, 2, 2, 2, 14],
};
const GLYPH_ALIASES = { '·': '-', '•': '-', '—': '-', '–': '-', '’': "'", '‘': "'", '“': '"', '”': '"', '×': 'X' };
const GLYPH_W = 5;
const GLYPH_H = 7;
const GLYPH_ADVANCE = 6; // 1 column of spacing

function glyphFor(ch) {
  const c = GLYPH_ALIASES[ch] ?? ch;
  return GLYPHS[c] ?? GLYPHS[c.toUpperCase()] ?? GLYPHS[c.normalize('NFD')[0]?.toUpperCase()] ?? GLYPHS['?'];
}

/** Width in pixels of `text` at integer `scale`. */
export function measureText(text, scale = 2) {
  const n = String(text ?? '').length;
  return n ? (n * GLYPH_ADVANCE - 1) * scale : 0;
}

/** Draws upper-cased text with the pixel font; returns the x after the last glyph. */
export function drawText(bitmap, text, x, y, { scale = 2, color = 'white' } = {}) {
  const s = Math.max(1, Math.round(scale));
  let cx = Math.round(x);
  for (const ch of String(text ?? '')) {
    const rows = glyphFor(ch);
    for (let row = 0; row < GLYPH_H; row++) {
      const bits = rows[row];
      if (!bits) continue;
      for (let col = 0; col < GLYPH_W; col++) {
        if (bits & (1 << (GLYPH_W - 1 - col))) fillRect(bitmap, cx + col * s, y + row * s, s, s, color);
      }
    }
    cx += GLYPH_ADVANCE * s;
  }
  return cx;
}

/** Truncates text with "..." so that it fits `maxWidth` at `scale`. */
export function fitText(text, maxWidth, scale = 2) {
  const str = String(text ?? '');
  const maxChars = Math.floor((maxWidth / Math.max(1, scale) + 1) / GLYPH_ADVANCE);
  if (str.length <= maxChars) return str;
  return maxChars <= 3 ? str.slice(0, Math.max(0, maxChars)) : `${str.slice(0, maxChars - 3).trimEnd()}...`;
}

// ---------------------------------------------------------------------------
// Decoding / encoding
// ---------------------------------------------------------------------------

/** Decodes any jimp-supported format; EXIF orientation is applied by jimp on read. */
export async function decode(buffer) {
  if (!buffer || !buffer.length) throw new Error('Empty image buffer');
  try {
    return await Jimp.fromBuffer(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
  } catch (err) {
    const head = Buffer.from(buffer.subarray(0, 12)).toString('latin1');
    if (/ftyp(heic|heix|hevc|mif1|msf1)/.test(head)) {
      throw new Error('HEIC photos cannot be decoded on the server; please upload a JPEG or PNG');
    }
    if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') {
      throw new Error('WebP photos cannot be decoded on the server; please upload a JPEG or PNG');
    }
    throw new Error(`Unsupported or corrupt image: ${err?.message ?? err}`);
  }
}

function hasTransparency(bitmap) {
  const { data } = bitmap;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

/** Flattens transparent pixels onto white so JPEG output doesn't turn them black. */
function flattenOnWhite(image) {
  if (!hasTransparency(image.bitmap)) return image;
  const bg = new Jimp({ width: image.bitmap.width, height: image.bitmap.height, color: 0xffffffff });
  bg.composite(image, 0, 0);
  return bg;
}

const toJpeg = (image, quality = 85) => image.getBuffer(JimpMime.jpeg, { quality });
const toPng = (image) => image.getBuffer(JimpMime.png);

function resizeToFit(image, maxW, maxH, { allowUpscale = false } = {}) {
  const { width, height } = image.bitmap;
  let s = Math.min(maxW / width, maxH / height);
  if (!allowUpscale) s = Math.min(1, s);
  if (Math.abs(s - 1) < 1e-9) return 1;
  image.resize({ w: Math.max(1, Math.round(width * s)), h: Math.max(1, Math.round(height * s)) });
  return s;
}

// ---------------------------------------------------------------------------
// Public API (docs/INTERNAL_API.md)
// ---------------------------------------------------------------------------

/**
 * Upright (EXIF-rotated) JPEG whose longest edge is at most `maxEdge`. The returned width and
 * height define the pixel space for every box the model returns about this image.
 */
export async function normalize(buffer, { maxEdge = THRESHOLDS.MAX_IMAGE_EDGE, quality = 85 } = {}) {
  let image = await decode(buffer);
  resizeToFit(image, maxEdge, maxEdge);
  image = flattenOnWhite(image);
  const out = await toJpeg(image, quality);
  return { buffer: out, width: image.bitmap.width, height: image.bitmap.height, mimeType: 'image/jpeg' };
}

/** Sorts, rounds and clamps a {x1,y1,x2,y2} box to the image; null if degenerate or invalid. */
export function clampBox(box, width, height) {
  if (!box) return null;
  const nums = [box.x1, box.y1, box.x2, box.y2].map(Number);
  if (!nums.every(Number.isFinite)) return null;
  let [x1, y1, x2, y2] = nums;
  if (x1 > x2) [x1, x2] = [x2, x1];
  if (y1 > y2) [y1, y2] = [y2, y1];
  x1 = Math.max(0, Math.min(width, x1));
  x2 = Math.max(0, Math.min(width, x2));
  y1 = Math.max(0, Math.min(height, y1));
  y2 = Math.max(0, Math.min(height, y2));
  if (x2 - x1 < 1 || y2 - y1 < 1) return null;
  return { x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2) };
}

/** Scales a box between pixel spaces (e.g. analysed size -> displayed size). */
export function scaleBox(box, fromSize, toSize) {
  if (!box || !fromSize || !toSize) return box ?? null;
  const sx = toSize.width / fromSize.width;
  const sy = toSize.height / fromSize.height;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return box;
  return { x1: box.x1 * sx, y1: box.y1 * sy, x2: box.x2 * sx, y2: box.y2 * sy };
}

/**
 * Converts a box in crop coordinates (as returned by the model about a `crop()` output) back
 * into the source image's pixel space using the crop's {offset, scale}.
 */
export function cropBoxToImage(box, { offset, scale }) {
  if (!box || !offset || !scale) return null;
  return {
    x1: Math.round(box.x1 / scale + offset.x),
    y1: Math.round(box.y1 / scale + offset.y),
    x2: Math.round(box.x2 / scale + offset.x),
    y2: Math.round(box.y2 / scale + offset.y),
  };
}

/**
 * Crops `box` (source pixel space) plus `pad` of its size on every side, then scales the region
 * so its longest edge is `size` (upscaling small defects up to 4x so the model sees detail).
 * With no usable box, the whole image is used. Mapping back: imgX = cropX / scale + offset.x.
 */
export async function crop(buffer, box, { pad = 0.2, size = 768, minRegion = 0.15, quality = 90 } = {}) {
  const image = await decode(buffer);
  const { width, height } = image.bitmap;
  const b = clampBox(box, width, height);
  let x0 = 0;
  let y0 = 0;
  let w = width;
  let h = height;
  if (b) {
    const bw = b.x2 - b.x1;
    const bh = b.y2 - b.y1;
    // Pad, and never go below `minRegion` of the image's short edge: tiny boxes lose context.
    const minSide = Math.round(Math.min(width, height) * minRegion);
    const rw = Math.min(width, Math.max(minSide, Math.round(bw * (1 + 2 * pad))));
    const rh = Math.min(height, Math.max(minSide, Math.round(bh * (1 + 2 * pad))));
    const cx = (b.x1 + b.x2) / 2;
    const cy = (b.y1 + b.y2) / 2;
    x0 = Math.round(Math.max(0, Math.min(width - rw, cx - rw / 2)));
    y0 = Math.round(Math.max(0, Math.min(height - rh, cy - rh / 2)));
    w = rw;
    h = rh;
  }
  if (x0 !== 0 || y0 !== 0 || w !== width || h !== height) image.crop({ x: x0, y: y0, w, h });
  const target = Math.max(1, Math.round(size));
  const scale = Math.min(4, target / Math.max(w, h));
  if (Math.abs(scale - 1) > 1e-9) {
    image.resize({ w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) });
  }
  const flat = flattenOnWhite(image);
  const out = await toJpeg(flat, quality);
  return { buffer: out, width: flat.bitmap.width, height: flat.bitmap.height, offset: { x: x0, y: y0 }, scale };
}

function drawBoxes(bitmap, boxes = [], { thickness, labelScale } = {}) {
  const { width, height } = bitmap;
  const t = thickness ?? Math.max(2, Math.round(Math.min(width, height) / 160));
  const ls = labelScale ?? Math.max(1, Math.round(Math.min(width, height) / 400));
  for (const item of boxes ?? []) {
    if (!item) continue;
    const b = clampBox(item.box ?? item, width, height);
    if (!b) continue;
    const color = colorOf(item.color ?? 'red');
    // Thin white halo keeps the box visible on busy or same-coloured backgrounds.
    strokeRect(bitmap, b.x1 - 1, b.y1 - 1, b.x2 - b.x1 + 2, b.y2 - b.y1 + 2, [255, 255, 255, 200], t + 2);
    strokeRect(bitmap, b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1, color, t);
    if (item.label) {
      const pad = 3 * ls;
      const text = fitText(String(item.label).toUpperCase(), Math.max(40, width - b.x1 - 2 * pad), ls);
      const tw = measureText(text, ls) + 2 * pad;
      const th = GLYPH_H * ls + 2 * pad;
      const tx = Math.min(b.x1, Math.max(0, width - tw));
      const ty = b.y1 - th >= 0 ? b.y1 - th : Math.min(height - th, b.y2);
      fillRect(bitmap, tx, ty, tw, th, color);
      drawText(bitmap, text, tx + pad, ty + pad, { scale: ls, color: 'white' });
    }
  }
}

/** PNG of `buffer` with coloured rectangles (box coords in the decoded image's pixel space). */
export async function annotate(buffer, boxes = []) {
  const image = await decode(buffer);
  drawBoxes(image.bitmap, boxes);
  return toPng(image);
}

function verdictInfo(verdict) {
  const v = typeof verdict === 'string' ? { verdict } : verdict ?? {};
  const kind = ['pass', 'fail', 'uncertain'].includes(String(v.verdict).toLowerCase()) ? String(v.verdict).toLowerCase() : 'uncertain';
  const title = { pass: 'VERIFIED FIXED', fail: 'NOT FIXED', uncertain: 'NEEDS HUMAN REVIEW' }[kind];
  const conf = Number.isFinite(Number(v.confidence)) && v.confidence !== null ? `${Math.round(Number(v.confidence))}%` : null;
  const reasons = Array.isArray(v.reasons) ? v.reasons.filter(Boolean).map(String) : [];
  const flags = Array.isArray(v.flags) ? v.flags.filter((f) => f?.code).map((f) => String(f.code).replace(/_/g, ' ')) : [];
  return { kind, title, conf, reasons, flags, color: VERDICT_COLOR[kind] };
}

/**
 * Evidence card PNG: verdict-coloured header bar, BEFORE | AFTER panels with boxes, and up to
 * three reasons. Boxes are in each image's decoded pixel space unless `beforeSize`/`afterSize`
 * (the space the boxes were produced in, e.g. the normalised analysed size) are given.
 */
export async function sideBySide({
  before,
  after,
  beforeBoxes = [],
  afterBoxes = [],
  verdict,
  beforeSize = null,
  afterSize = null,
  panelHeight = 480,
  maxPanelWidth = 720,
} = {}) {
  const [bImg, aImg] = await Promise.all([decode(before), decode(after)]);
  const prepared = [
    [bImg, beforeBoxes, beforeSize],
    [aImg, afterBoxes, afterSize],
  ].map(([img, boxes, space]) => {
    const orig = { width: img.bitmap.width, height: img.bitmap.height };
    resizeToFit(img, maxPanelWidth, panelHeight, { allowUpscale: true });
    const shown = { width: img.bitmap.width, height: img.bitmap.height };
    const from = space?.width && space?.height ? space : orig;
    const scaled = (boxes ?? []).filter(Boolean).map((it) => ({ ...it, box: scaleBox(it.box ?? it, from, shown) }));
    drawBoxes(img.bitmap, scaled, {
      thickness: Math.max(3, Math.round(panelHeight / 120)),
      labelScale: 2,
    });
    return img;
  });

  const info = verdictInfo(verdict);
  const M = 24; // outer margin
  const GAP = 24;
  const HEADER = 72;
  const CAPTION = 40;
  const LINE = 26;
  const panelW = Math.max(...prepared.map((i) => i.bitmap.width));
  const panelH = Math.max(...prepared.map((i) => i.bitmap.height));
  const width = M * 2 + panelW * 2 + GAP;
  const reasonLines = info.reasons.slice(0, 3);
  if (!reasonLines.length && info.flags.length) reasonLines.push(`Flags: ${info.flags.join(', ')}`);
  const footer = reasonLines.length ? 16 + reasonLines.length * LINE + 8 : 0;
  const height = HEADER + M + CAPTION + panelH + footer + M;

  const card = new Jimp({ width, height, color: 0xf4f5f7ff });
  const bm = card.bitmap;

  // Header bar: verdict title left, confidence right, brand under it.
  fillRect(bm, 0, 0, width, HEADER, info.color);
  drawText(bm, info.title, M, 18, { scale: 4, color: 'white' });
  if (info.conf) {
    const label = `CONFIDENCE ${info.conf}`;
    drawText(bm, label, width - M - measureText(label, 3), 23, { scale: 3, color: 'white' });
  }
  drawText(bm, 'GHOSTLINE PROOF-OF-FIX', M, HEADER - 14, { scale: 1, color: [255, 255, 255, 220] });

  // Panels.
  const captions = ['BEFORE', 'AFTER'];
  prepared.forEach((img, i) => {
    const px = M + i * (panelW + GAP);
    const py = HEADER + M + CAPTION;
    drawText(bm, captions[i], px, HEADER + M + 8, { scale: 3, color: 'ink' });
    // Frame, then centre the photo inside the panel slot.
    fillRect(bm, px - 2, py - 2, panelW + 4, panelH + 4, 'frame');
    fillRect(bm, px, py, panelW, panelH, 'white');
    const ox = px + Math.floor((panelW - img.bitmap.width) / 2);
    const oy = py + Math.floor((panelH - img.bitmap.height) / 2);
    card.composite(img, ox, oy);
  });

  // Footer reasons.
  let fy = HEADER + M + CAPTION + panelH + 16;
  for (const reason of reasonLines) {
    fillRect(bm, M, fy + 4, 6, 6 * 2, info.color);
    drawText(bm, fitText(reason.toUpperCase(), width - 2 * M - 18, 2), M + 16, fy + 2, { scale: 2, color: 'ink' });
    fy += LINE;
  }

  return toPng(card);
}

export function toBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

export function toDataUrl(buffer, mimeType = 'image/jpeg') {
  return `data:${mimeType};base64,${toBase64(buffer)}`;
}
