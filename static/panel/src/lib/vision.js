/**
 * Pure image maths for the ghost-overlay capture (no DOM; unit-tested in test/ui-panel.vision.test.js).
 *
 * - toGray: RGBA -> luminance Float32Array
 * - ncc: zero-mean normalized cross-correlation of two equally sized gray images
 * - alignment: NCC at zero shift plus a coarse shift search that tells the technician which way to move
 * - sobel / edgeOverlay: edge map of the BEFORE photo for the "trace the edges" ghost mode
 */

/** Alignment working resolution (the brief asks for 64x48 grayscale frames). */
export const ALIGN_W = 64;
export const ALIGN_H = 48;

/** Score at or above which the meter turns green and Snap is encouraged. */
export const GOOD_ALIGNMENT = 0.6;
/** Score below which we warn the technician (the backend may raise LOW_ALIGNMENT). */
export const POOR_ALIGNMENT = 0.35;

/**
 * Convert RGBA pixel data to luminance (Rec. 601).
 * @param {Uint8ClampedArray|number[]} rgba
 * @param {number} w
 * @param {number} h
 * @returns {Float32Array}
 */
export function toGray(rgba, w, h) {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    out[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return out;
}

/**
 * Normalized cross-correlation over the overlapping window when `b` is offset by (dx, dy) relative to `a`.
 * Compares a(x, y) with b(x + dx, y + dy). Returns a value in [-1, 1]; 0 when either window is flat.
 */
export function nccShifted(a, b, w, h, dx = 0, dy = 0) {
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(w, w - dx);
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(h, h - dy);
  const count = (x1 - x0) * (y1 - y0);
  if (count <= 0) return 0;
  let sa = 0;
  let sb = 0;
  for (let y = y0; y < y1; y += 1) {
    const ra = y * w;
    const rb = (y + dy) * w + dx;
    for (let x = x0; x < x1; x += 1) {
      sa += a[ra + x];
      sb += b[rb + x];
    }
  }
  const ma = sa / count;
  const mb = sb / count;
  let num = 0;
  let va = 0;
  let vb = 0;
  for (let y = y0; y < y1; y += 1) {
    const ra = y * w;
    const rb = (y + dy) * w + dx;
    for (let x = x0; x < x1; x += 1) {
      const da = a[ra + x] - ma;
      const db = b[rb + x] - mb;
      num += da * db;
      va += da * da;
      vb += db * db;
    }
  }
  const den = Math.sqrt(va * vb);
  if (den < 1e-6) return 0;
  return Math.max(-1, Math.min(1, num / den));
}

/** Zero-shift NCC. */
export function ncc(a, b, w, h) {
  return nccShifted(a, b, w, h, 0, 0);
}

/**
 * Alignment of a live frame against the BEFORE template.
 * `score` is the zero-shift NCC clamped to [0, 1] (what the meter shows and what we upload).
 * `dx`/`dy` is the best coarse shift; positive dx means the scene sits further right in the frame than
 * in the BEFORE photo (so the camera should pan right), positive dy means it sits lower (tilt down).
 * @returns {{score:number, best:number, dx:number, dy:number}}
 */
export function alignment(before, frame, w = ALIGN_W, h = ALIGN_H, { maxShift = 8, step = 2 } = {}) {
  const zero = ncc(before, frame, w, h);
  let best = zero;
  let bdx = 0;
  let bdy = 0;
  for (let dy = -maxShift; dy <= maxShift; dy += step) {
    for (let dx = -maxShift; dx <= maxShift; dx += step) {
      if (dx === 0 && dy === 0) continue;
      const s = nccShifted(before, frame, w, h, dx, dy);
      // Prefer the zero shift unless a shift is clearly better (avoids a jittery hint when aligned).
      if (s > best + 0.02) {
        best = s;
        bdx = dx;
        bdy = dy;
      }
    }
  }
  return { score: clamp01(zero), best: clamp01(best), dx: bdx, dy: bdy };
}

/**
 * Turn an alignment result into a short instruction for the technician, or null when no move helps.
 * @param {{score:number, best:number, dx:number, dy:number}} a
 * @param {number} w working width (for relative magnitude)
 */
export function alignmentHint(a, w = ALIGN_W) {
  if (!a) return null;
  if (a.score >= 0.8) return 'Hold steady';
  if (a.best < 0.25) return 'Find the spot shown by the ghost';
  if (a.best - a.score < 0.05) {
    return a.score >= GOOD_ALIGNMENT ? 'Hold steady' : 'Move closer or step back to match the ghost';
  }
  const parts = [];
  const minMove = Math.max(1, Math.round(w / 32));
  if (a.dx >= minMove) parts.push('pan right');
  else if (a.dx <= -minMove) parts.push('pan left');
  if (a.dy >= minMove) parts.push('tilt down');
  else if (a.dy <= -minMove) parts.push('tilt up');
  if (!parts.length) return 'Hold steady';
  const text = parts.join(' and ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Sobel gradient magnitude.
 * @returns {Float32Array} magnitude per pixel (border pixels are 0)
 */
export function sobel(gray, w, h) {
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const tl = gray[i - w - 1];
      const t = gray[i - w];
      const tr = gray[i - w + 1];
      const l = gray[i - 1];
      const r = gray[i + 1];
      const bl = gray[i + w - 1];
      const b = gray[i + w];
      const br = gray[i + w + 1];
      const gx = tr + 2 * r + br - tl - 2 * l - bl;
      const gy = bl + 2 * b + br - tl - 2 * t - tr;
      mag[i] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return mag;
}

/** Value at the given percentile (0-1) of a typed array, via a 256-bin histogram (fast, approximate). */
export function percentile(values, p) {
  let max = 0;
  for (let i = 0; i < values.length; i += 1) if (values[i] > max) max = values[i];
  if (max <= 0) return 0;
  const bins = new Uint32Array(256);
  for (let i = 0; i < values.length; i += 1) bins[Math.min(255, Math.floor((values[i] / max) * 256))] += 1;
  const target = p * values.length;
  let acc = 0;
  for (let k = 0; k < 256; k += 1) {
    acc += bins[k];
    if (acc >= target) return Math.min(max, ((k + 1) / 256) * max);
  }
  return max;
}

/**
 * Build RGBA pixels for the edge-only ghost: strong edges become opaque glowing lines, the rest transparent.
 * Threshold adapts to the photo (keeps roughly the strongest 14% of gradients).
 * @param {Float32Array} mag sobel magnitude
 * @param {{r:number,g:number,b:number}} color
 * @returns {Uint8ClampedArray}
 */
export function edgeOverlay(mag, w, h, color = { r: 120, g: 230, b: 255 }, keep = 0.14) {
  const lo = percentile(mag, 1 - keep);
  const hi = Math.max(lo + 1e-3, percentile(mag, 0.995));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, p = 0; i < w * h; i += 1, p += 4) {
    const m = mag[i];
    if (m <= lo) continue;
    const t = Math.min(1, (m - lo) / (hi - lo));
    out[p] = color.r;
    out[p + 1] = color.g;
    out[p + 2] = color.b;
    out[p + 3] = Math.round(90 + 165 * t);
  }
  return out;
}

export function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}
