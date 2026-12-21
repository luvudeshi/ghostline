#!/usr/bin/env node
/**
 * Generates the built-in sample photos for Ghostline's one-click "Load sample data" installer.
 *
 *   node tools/make-sample-placeholders.mjs [--out static/audit/public/sample] [--size 1024x768] [--only id,id]
 *
 * Writes static/audit/public/sample/<case>/{before.jpg,after.jpg} and sample/manifest.json from
 * tools/sample-cases.mjs. Each photo is a small physically-flavoured render, built to read like a
 * phone snapshot to a vision model:
 *   1. a material layer (albedo + height + gloss + metal) for the scene: painted plaster wall,
 *      suspended ceiling, tiled floor or plant-room pipework, with the case's asset plate and defect;
 *   2. shading from that height field (bump lighting, cast shadows, speculars, metal reflections)
 *      under the visit's own light (direction, colour temperature, light pools);
 *   3. a camera: perspective (keystone / tilt), roll, shift and zoom per shot, supersampled;
 *   4. a phone pipeline: auto exposure, vignette, highlight roll-off, sharpening, sensor noise, JPEG.
 * The before and after photo of a case share the scene and differ by a small camera move (about
 * 1-2 % when lined up with the ghost; more for uncertain) and another light direction at a similar
 * white balance, except the deliberate copies (identical / reused), which are
 * byte-identical. JPEGs carry a minimal EXIF block (camera make/model, orientation, capture-time
 * fields with an unset clock) that the installer stamps with real capture times at upload
 * (static/audit/src/lib/samplePlan.js stampCaptureTime). Deterministic: same input -> same bytes.
 *
 * Replace them with real photos (fixtures/photos) via tools/import-photos-to-sample.mjs.
 */
import { mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp, JimpMime, loadFont } from 'jimp';
import { SANS_64_BLACK } from 'jimp/fonts';
import { dhash, hamming } from '../src/pipeline/hash.js';
import { SAMPLE_CASES } from './sample-cases.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
export const DEFAULT_OUT = path.join(REPO, 'static', 'audit', 'public', 'sample');
export const MAX_BYTES = 250 * 1024;

// ---------------------------------------------------------------------------------------------
// Deterministic randomness and noise
// ---------------------------------------------------------------------------------------------

export function hashSeed(str) {
  let h = 2166136261;
  for (const ch of String(str)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rngFrom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.int = (lo, hi) => Math.floor(next.range(lo, hi + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.sign = () => (next() < 0.5 ? -1 : 1);
  next.gauss = () => next() + next() + next() - 1.5;
  return next;
}

function hash2(ix, iy, seed) {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}

/** Smooth value noise in [-1, 1], lattice of `cell` px (or [cx, cy] for stretched grain). */
function noise(seed, cell) {
  const [cx, cy] = Array.isArray(cell) ? cell : [cell, cell];
  return (x, y) => {
    const fx = x / cx;
    const fy = y / cy;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    let tx = fx - ix;
    let ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const a = hash2(ix, iy, seed);
    const b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed);
    const d = hash2(ix + 1, iy + 1, seed);
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
}

function fbm(seed, cell, octaves = 4, gain = 0.5) {
  const [cx, cy] = Array.isArray(cell) ? cell : [cell, cell];
  const ns = Array.from({ length: octaves }, (_, k) => noise(seed + k * 1013, [cx / 2 ** k, cy / 2 ** k]));
  let norm = 0;
  for (let k = 0, a = 1; k < octaves; k++, a *= gain) norm += a;
  return (x, y) => {
    let s = 0;
    let a = 1;
    for (const f of ns) {
      s += a * f(x, y);
      a *= gain;
    }
    return s / norm;
  };
}

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (e0, e1, v) => {
  const t = clamp((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (c, f) => [c[0] * f, c[1] * f, c[2] * f];
const rgb = (r, g, b) => [r / 255, g / 255, b / 255];

// ---------------------------------------------------------------------------------------------
// Material surface (texture space)
// ---------------------------------------------------------------------------------------------

class Surface {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    const n = w * h;
    this.alb = new Float32Array(n * 3);
    this.hgt = new Float32Array(n);
    this.gloss = new Float32Array(n);
    this.metal = new Float32Array(n);
    this.shad = new Float32Array(n).fill(1);
    this.emit = new Float32Array(n);
    this.env = null; // optional (x, y) -> reflected brightness for glossy dielectric floors
  }
  each(x0, y0, x1, y1, fn) {
    const xa = Math.max(0, Math.floor(x0));
    const xb = Math.min(this.w, Math.ceil(x1));
    const ya = Math.max(0, Math.floor(y0));
    const yb = Math.min(this.h, Math.ceil(y1));
    for (let y = ya; y < yb; y++) for (let x = xa, i = y * this.w + xa; x < xb; x++, i++) fn(x, y, i);
  }
  set(i, c) {
    this.alb[i * 3] = c[0];
    this.alb[i * 3 + 1] = c[1];
    this.alb[i * 3 + 2] = c[2];
  }
  get(i) {
    return [this.alb[i * 3], this.alb[i * 3 + 1], this.alb[i * 3 + 2]];
  }
  blend(i, c, a) {
    if (a <= 0) return;
    const k = Math.min(1, a);
    const j = i * 3;
    this.alb[j] += (c[0] - this.alb[j]) * k;
    this.alb[j + 1] += (c[1] - this.alb[j + 1]) * k;
    this.alb[j + 2] += (c[2] - this.alb[j + 2]) * k;
  }
  /** Multiplies albedo by `c` with strength `a` (stains, dirt, wetness). */
  tint(i, c, a) {
    if (a <= 0) return;
    const k = Math.min(1, a);
    const j = i * 3;
    this.alb[j] *= 1 + (c[0] - 1) * k;
    this.alb[j + 1] *= 1 + (c[1] - 1) * k;
    this.alb[j + 2] *= 1 + (c[2] - 1) * k;
  }
}

/** Signed distance to a rounded rectangle given by its box. */
function sdBox(x, y, x0, y0, x1, y1, r = 0) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const qx = Math.abs(x - cx) - ((x1 - x0) / 2 - r);
  const qy = Math.abs(y - cy) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Soft cast shadow of a shape (sdf) lifted `lift` px off the surface, under light L. */
function castShadow(S, L, sdf, box, lift, blur, strength) {
  const ox = (-L.dir[0] / L.dir[2]) * lift;
  const oy = (-L.dir[1] / L.dir[2]) * lift;
  const pad = blur + Math.abs(ox) + Math.abs(oy) + 2;
  S.each(box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad, (x, y, i) => {
    if (sdf(x, y) < 0) return; // the caster itself
    const d = sdf(x - ox, y - oy);
    const s = (1 - smooth(-blur * 0.4, blur, d)) * strength;
    if (s > 0) S.shad[i] *= 1 - s;
  });
}

/** Paints a raised rounded box: albedo fn, height with a bevel, gloss/metal. */
function raisedBox(S, x0, y0, x1, y1, { r = 4, h = 4, bevel = 3, color, gloss = 0, metal = 0, alb = null }) {
  S.each(x0 - 1, y0 - 1, x1 + 1, y1 + 1, (x, y, i) => {
    const d = sdBox(x, y, x0, y0, x1, y1, r);
    if (d > 0.5) return;
    const a = clamp(0.5 - d);
    const hh = h * smooth(0, bevel, -d);
    S.hgt[i] = S.hgt[i] * (1 - a) + (S.hgt[i] + hh) * a;
    S.blend(i, alb ? alb(x, y) : color, a);
    S.gloss[i] = S.gloss[i] * (1 - a) + gloss * a;
    S.metal[i] = S.metal[i] * (1 - a) + metal * a;
  });
}

// ---------------------------------------------------------------------------------------------
// Text (asset plates, pipe labels, signs) from jimp's bundled Open Sans
// ---------------------------------------------------------------------------------------------

let FONT = null;
const textCache = new Map();

export async function loadAssets() {
  if (!FONT) FONT = await loadFont(SANS_64_BLACK);
}

/** Ink coverage mask of `text`, trimmed to the ink box. */
function textMask(text) {
  if (textCache.has(text)) return textCache.get(text);
  if (!FONT) throw new Error('call loadAssets() before rendering');
  const w = Math.max(64, text.length * 52 + 40);
  const img = new Jimp({ width: w, height: 90, color: 0xffffffff });
  img.print({ font: FONT, x: 10, y: 4, text });
  const { data } = img.bitmap;
  let x0 = w;
  let y0 = 90;
  let x1 = 0;
  let y1 = 0;
  const a = new Float32Array(w * 90);
  for (let y = 0; y < 90; y++) {
    for (let x = 0; x < w; x++) {
      const v = 1 - data[(y * w + x) * 4] / 255;
      a[y * w + x] = v;
      if (v > 0.25) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
  }
  const mw = x1 - x0 + 1;
  const mh = y1 - y0 + 1;
  const m = new Float32Array(mw * mh);
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) m[y * mw + x] = a[(y + y0) * w + x + x0];
  const out = { w: mw, h: mh, a: m };
  textCache.set(text, out);
  return out;
}

const textWidth = (text, capH) => {
  const m = textMask(text);
  return (m.w * capH) / m.h;
};

/** Draws text with its ink box's top-left at (x, y), ink height capH. Engraved by `depth`. */
function drawText(S, text, x, y, capH, color, { depth = 0.4, alpha = 1 } = {}) {
  const m = textMask(text);
  const s = m.h / capH;
  const w = m.w / s;
  S.each(x - 1, y - 1, x + w + 1, y + capH + 1, (px, py, i) => {
    const u = (px - x) * s;
    const v = (py - y) * s;
    const ix = Math.floor(u);
    const iy = Math.floor(v);
    if (ix < -1 || iy < -1 || ix > m.w || iy > m.h) return;
    const at = (xx, yy) => (xx < 0 || yy < 0 || xx >= m.w || yy >= m.h ? 0 : m.a[yy * m.w + xx]);
    const fx = u - ix;
    const fy = v - iy;
    const k = (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
    if (k <= 0) return;
    S.blend(i, color, k * alpha);
    S.hgt[i] -= depth * k;
  });
  return w;
}

/**
 * Asset tag plate. style: 'traffolyte' (engraved laminate, screwed), 'yellow' (engraved yellow
 * laminate), 'label' (printed asset sticker with a red ASSET band). Returns the plate box.
 */
function assetPlate(S, L, x, y, text, { capH = 34, style = 'traffolyte' } = {}) {
  const tw = textWidth(text, capH);
  const padX = capH * (style === 'label' ? 0.5 : 0.9);
  const padY = capH * 0.42;
  const head = style === 'label' ? capH * 0.62 : 0;
  const w = tw + 2 * padX;
  const h = capH + 2 * padY + head;
  const box = [x, y, x + w, y + h];
  const sdf = (px, py) => sdBox(px, py, ...box, 5);
  castShadow(S, L, sdf, box, style === 'label' ? 1.2 : 3, style === 'label' ? 2 : 4, 0.42);
  const bg = style === 'yellow' ? rgb(236, 196, 40) : style === 'label' ? rgb(244, 244, 240) : rgb(238, 238, 232);
  const ink = rgb(24, 24, 26);
  raisedBox(S, ...box, { r: style === 'label' ? 3 : 5, h: style === 'label' ? 0.6 : 2.6, bevel: 1.5, color: bg, gloss: 0.22 });
  if (style === 'label') {
    S.each(x + 3, y + 3, x + w - 3, y + 3 + head, (px, py, i) => S.blend(i, rgb(196, 36, 40), 1));
    drawText(S, 'ASSET', x + 8, y + 3 + head * 0.22, head * 0.56, rgb(250, 250, 250), { depth: 0 });
  } else {
    for (const sx of [x + padX * 0.42, x + w - padX * 0.42]) {
      const sy = y + h / 2;
      raisedBox(S, sx - 6, sy - 6, sx + 6, sy + 6, { r: 6, h: 1.8, bevel: 4, color: rgb(170, 172, 176), gloss: 0.5, metal: 0.7 });
      S.each(sx - 5, sy - 1, sx + 5, sy + 1, (px, py, i) => S.blend(i, rgb(60, 60, 64), 0.8));
    }
  }
  drawText(S, text, x + padX, y + padY + head, capH, ink, { depth: style === 'label' ? 0 : 0.5 });
  return box;
}

// ---------------------------------------------------------------------------------------------
// Cracks: polylines rasterized into a local signed-distance buffer
// ---------------------------------------------------------------------------------------------

/** Random-walk crack polyline with mean reversion towards `angle`. */
function crackPath(rng, x, y, angle, length, { step = 4, wander = 0.32, jitter = 0.9 } = {}) {
  let wf = 1;
  const pts = [[x, y, wf]];
  let a = angle;
  for (let d = 0; d < length; d += step) {
    a += rng.range(-wander, wander) - (a - angle) * 0.18;
    x += Math.cos(a) * step + rng.range(-jitter, jitter);
    y += Math.sin(a) * step + rng.range(-jitter, jitter);
    wf = clamp(wf + rng.range(-0.22, 0.22) - (wf - 1) * 0.15, 0.35, 1.6);
    pts.push([x, y, wf]);
  }
  return pts;
}

/** paths: [{pts, w0, w1}] -> {x0, y0, bw, bh, sd: Float32Array, t: Float32Array} (sd < 0 inside). */
function crackField(paths, pad = 12) {
  const all = paths.flatMap((p) => p.pts);
  const x0 = Math.floor(Math.min(...all.map((p) => p[0])) - pad);
  const y0 = Math.floor(Math.min(...all.map((p) => p[1])) - pad);
  const bw = Math.ceil(Math.max(...all.map((p) => p[0])) + pad) - x0;
  const bh = Math.ceil(Math.max(...all.map((p) => p[1])) + pad) - y0;
  const sd = new Float32Array(bw * bh).fill(1e9);
  for (const { pts, w0, w1 } of paths) {
    for (let k = 1; k < pts.length; k++) {
      const [ax, ay] = pts[k - 1];
      const [bx, by] = pts[k];
      const wa = (w0 + (w1 - w0) * ((k - 1) / (pts.length - 1))) * (pts[k - 1][2] ?? 1);
      const wb = (w0 + (w1 - w0) * (k / (pts.length - 1))) * (pts[k][2] ?? 1);
      const r = Math.max(wa, wb) / 2 + pad;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy || 1;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r - y0)); y <= Math.min(bh - 1, Math.ceil(Math.max(ay, by) + r - y0)); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r - x0)); x <= Math.min(bw - 1, Math.ceil(Math.max(ax, bx) + r - x0)); x++) {
          const px = x + x0;
          const py = y + y0;
          const t = clamp(((px - ax) * dx + (py - ay) * dy) / l2);
          const d = Math.hypot(px - ax - t * dx, py - ay - t * dy) - (wa + (wb - wa) * t) / 2;
          const j = y * bw + x;
          if (d < sd[j]) sd[j] = d;
        }
      }
    }
  }
  return { x0, y0, bw, bh, sd, at: (x, y) => (x < x0 || y < y0 || x >= x0 + bw || y >= y0 + bh ? 1e9 : sd[(y - y0) * bw + (x - x0)]) };
}

/** Renders an open crack: dark groove, crumbly lips, a little dust. `k` scales visibility. */
function paintCrack(S, field, { core = rgb(58, 52, 46), depth = 3, lip = 2.2, k = 1, chipColor = null, seed = 1 }) {
  const n = noise(seed, 3);
  S.each(field.x0, field.y0, field.x0 + field.bw, field.y0 + field.bh, (x, y, i) => {
    const d = field.sd[(y - field.y0) * field.bw + (x - field.x0)] + n(x, y) * 0.35;
    if (d > lip + 2) return;
    if (d < 0.6) {
      const a = clamp(0.6 - d) * k;
      S.blend(i, core, a * 0.92);
      S.hgt[i] -= depth * a;
      S.gloss[i] *= 1 - a;
    } else {
      const a = (1 - smooth(0.6, lip + 2, d)) * k;
      S.tint(i, [0.84, 0.82, 0.8], a * 0.55);
      S.hgt[i] -= 0.8 * a;
      if (chipColor && n(x * 2.3, y * 2.3) > 0.35) S.blend(i, chipColor, a * 0.7);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Scenes. Each paints a Surface and returns { view } (base camera framing in texture px).
// state: 'defect' | 'still' | 'repaired' | 'clean' | 'recurred' | 'repaired2'
// ---------------------------------------------------------------------------------------------

export const TEX = { w: 1800, h: 1350 };
const FRAME = { cx: 900, cy: 675, hw: 560, hh: 420 }; // the region every view keeps in shot

const PAINTS = {
  warmWhite: rgb(230, 224, 210),
  magnolia: rgb(232, 222, 198),
  paleGrey: rgb(212, 214, 212),
  sage: rgb(198, 208, 192),
  blueGrey: rgb(182, 194, 204),
  stone: rgb(214, 204, 188),
};

function wallScene(S, c) {
  const rng = rngFrom(c.seed);
  const mat = rngFrom(c.matSeed);
  const L = c.light;
  const look = c.look || {};
  const fixture = look.fixture || rng.pick(['outlet', 'door-head', 'lift', 'joint']);
  const paint = PAINTS[look.paint] || mat.pick(Object.values(PAINTS));
  const { cx, cy, hw, hh } = FRAME;
  const floorY = cy + hh - rng.int(40, 95);
  const skirtH = mat.int(78, 100);
  const skirtTop = floorY - skirtH;
  const skirtC = mat.pick([rgb(240, 238, 232), rgb(96, 98, 104), rgb(128, 96, 66)]);
  const floorKind = mat.pick(['carpet', 'vinyl']);

  // painted plaster: low-frequency trowel waves + roller orange peel
  const big = fbm(c.matSeed ^ 11, 300, 3);
  const mid = fbm(c.seed ^ 12, 45, 2);
  const peel = noise(c.seed ^ 13, 2.4);
  const peel2 = fbm(c.seed ^ 14, 7, 2);
  const wave = fbm(c.seed ^ 15, 160, 2);
  S.fine = (x, y) => 0.22 * peel(x, y) + 0.45 * peel2(x, y);
  S.wallBottom = skirtTop;
  S.each(0, 0, S.w, skirtTop, (x, y, i) => {
    S.set(i, mul(paint, 1 + 0.03 * big(x, y) + 0.012 * mid(x, y)));
    S.hgt[i] = 0.22 * peel(x, y) + 0.45 * peel2(x, y) + 9 * wave(x, y);
    S.gloss[i] = 0.05;
  });
  // scuffs and a few nail pops
  for (let k = 0; k < 7; k++) {
    const sx = rng.range(0, S.w);
    const sy = skirtTop - rng.range(5, 140);
    const rx = rng.range(10, 45);
    const ry = rng.range(2, 6);
    S.each(sx - rx, sy - ry, sx + rx, sy + ry, (x, y, i) => {
      const d = ((x - sx) / rx) ** 2 + ((y - sy) / ry) ** 2;
      if (d < 1) S.tint(i, [0.8, 0.79, 0.78], (1 - d) * 0.35);
    });
  }
  // skirting with a rounded top
  S.each(0, skirtTop, S.w, floorY, (x, y, i) => {
    const t = y - skirtTop;
    S.set(i, mul(skirtC, 1 + 0.02 * mid(x, y)));
    S.hgt[i] = 10 + 6 * smooth(0, 12, t) - (t > skirtH - 3 ? 4 : 0);
    S.gloss[i] = 0.3;
  });
  castShadow(S, L, (x, y) => sdBox(x, y, -50, skirtTop, S.w + 50, floorY), [0, skirtTop, S.w, floorY], 8, 6, 0.25);
  // floor strip
  const fl = fbm(c.matSeed ^ 16, 2.5, 2);
  const carpet = mat.pick([rgb(70, 74, 82), rgb(96, 88, 80), rgb(62, 70, 66)]);
  const vinyl = mat.pick([rgb(150, 150, 146), rgb(168, 160, 150)]);
  S.each(0, floorY, S.w, S.h, (x, y, i) => {
    const v = fl(x, y);
    S.set(i, floorKind === 'carpet' ? mul(carpet, 1 + 0.18 * v) : mul(vinyl, 1 + 0.05 * v + 0.04 * big(x * 4, y * 4)));
    S.hgt[i] = floorKind === 'carpet' ? 0.9 * v : 0;
    S.gloss[i] = floorKind === 'carpet' ? 0 : 0.25;
    S.shad[i] *= 0.62 + 0.38 * smooth(0, 60, y - floorY);
  });
  // ambient occlusion along the skirting
  S.each(0, skirtTop - 40, S.w, skirtTop, (x, y, i) => (S.shad[i] *= 1 - 0.18 * (1 - smooth(0, 40, skirtTop - y))));

  // --- fixture + where the crack starts
  const dr = rngFrom(c.defectSeed);
  let start;
  let angle;
  let length;
  let crackStyle = 'diag';
  const keepOut = [];
  if (fixture === 'outlet' || fixture === 'joint') {
    const ow = fixture === 'outlet' ? 150 : 86;
    const oh = 86;
    const ox = cx + rng.range(-300, -120);
    const oy = Math.min(skirtTop - 360, cy - rng.range(60, 140));
    const box = [ox, oy, ox + ow, oy + oh];
    castShadow(S, L, (x, y) => sdBox(x, y, ...box, 6), box, 9, 7, 0.4);
    raisedBox(S, ...box, { r: 6, h: 7, bevel: 4, color: rgb(242, 242, 238), gloss: 0.35 });
    const sockets = fixture === 'outlet' ? [ox + 38, ox + 112] : [ox + 43];
    for (const sx of sockets) {
      const sy = oy + oh / 2;
      if (fixture === 'outlet') {
        for (const [dx, dy, w, h] of [[-3, -22, 7, 15], [-21, 6, 15, 7], [7, 6, 15, 7]]) {
          S.each(sx + dx, sy + dy, sx + dx + w, sy + dy + h, (x, y, i) => {
            S.blend(i, rgb(28, 28, 30), 1);
            S.hgt[i] -= 3;
          });
        }
        raisedBox(S, sx + 20, oy + 10, sx + 32, oy + 26, { r: 2, h: 3, bevel: 1, color: rgb(236, 236, 232), gloss: 0.3 });
      } else {
        for (const dy of [-18, 8]) {
          S.each(sx - 10, sy + dy, sx + 10, sy + dy + 13, (x, y, i) => {
            S.blend(i, rgb(30, 30, 32), 1);
            S.hgt[i] -= 3;
          });
        }
      }
    }
    keepOut.push(box);
    if (fixture === 'outlet') {
      start = [ox + ow + 4, oy + oh * dr.range(0.55, 0.9)];
      angle = dr.range(0.75, 1.05); // down and right, towards the skirting
      length = Math.min(dr.range(340, 420), (skirtTop - start[1]) / Math.sin(angle) + 10);
    } else {
      // plasterboard joint: an almost straight vertical crack along the taped joint
      crackStyle = 'joint';
      const jx = ox + ow + dr.range(150, 230);
      start = [jx, cy - hh * 0.55];
      angle = Math.PI / 2 + dr.range(-0.05, 0.05);
      length = dr.range(330, 390);
      // white PVC trunking above the skirting (printer bay power)
      const ty = skirtTop - rng.int(150, 230);
      const tb = [-20, ty, S.w + 20, ty + 56];
      castShadow(S, L, (x, y) => sdBox(x, y, ...tb, 3), tb, 12, 8, 0.35);
      raisedBox(S, ...tb, { r: 3, h: 12, bevel: 6, color: rgb(238, 238, 234), gloss: 0.3 });
      S.each(-20, ty + 26, S.w + 20, ty + 28, (x, y, i) => (S.hgt[i] -= 2));
      keepOut.push(tb);
    }
  } else if (fixture === 'lift') {
    // brushed stainless lift door frame + call station
    const side = rng.sign();
    const fx = side < 0 ? cx - hw - 60 : cx + hw - 220;
    const frame = [fx, -20, fx + 280, floorY];
    const brush = noise(c.seed ^ 21, [0.6, 90]);
    castShadow(S, L, (x, y) => sdBox(x, y, ...frame), frame, 10, 10, 0.4);
    raisedBox(S, ...frame, {
      r: 2,
      h: 10,
      bevel: 5,
      alb: (x, y) => mul(rgb(172, 176, 180), 1 + 0.06 * brush(x, y)),
      gloss: 0.6,
      metal: 0.85,
    });
    const doorX = side < 0 ? fx - 900 : fx + 260;
    S.each(doorX, -20, doorX + 640, floorY, (x, y, i) => {
      S.set(i, mul(rgb(150, 154, 158), 1 + 0.05 * brush(x, y)));
      S.metal[i] = 0.8;
      S.gloss[i] = 0.5;
      S.hgt[i] = 2;
    });
    const px = side < 0 ? fx + 280 + rng.range(90, 150) : fx - rng.range(200, 250);
    const py = cy - rng.range(230, 170);
    const panel = [px, py, px + 108, py + 250];
    castShadow(S, L, (x, y) => sdBox(x, y, ...panel, 4), panel, 6, 6, 0.4);
    raisedBox(S, ...panel, { r: 4, h: 4, bevel: 2, alb: (x, y) => mul(rgb(180, 184, 188), 1 + 0.05 * brush(x, y)), gloss: 0.6, metal: 0.85 });
    for (const [by, up] of [[py + 80, true], [py + 170, false]]) {
      const bx = px + 54;
      raisedBox(S, bx - 26, by - 26, bx + 26, by + 26, { r: 26, h: 3, bevel: 3, color: rgb(60, 62, 66), gloss: 0.4, metal: 0.4 });
      S.each(bx - 22, by - 22, bx + 22, by + 22, (x, y, i) => {
        const d = Math.hypot(x - bx, y - by);
        if (d > 18 && d < 22) S.emit[i] = 0.45; // lit ring
      });
      S.each(bx - 11, by - 10, bx + 11, by + 10, (x, y, i) => {
        const t = up ? (y - (by - 9)) / 18 : ((by + 9) - y) / 18;
        if (t >= 0 && t <= 1 && Math.abs(x - bx) <= t * 10) S.blend(i, rgb(235, 235, 235), 1);
      });
    }
    keepOut.push(panel, frame);
    start = side < 0 ? [px + 108 + 3, py + 250 - 20] : [px - 3, py + 250 - 20];
    angle = side < 0 ? dr.range(0.95, 1.25) : Math.PI - dr.range(0.95, 1.25);
    length = Math.min(dr.range(300, 380), (skirtTop - start[1]) / Math.sin(angle) + 6);
  } else {
    // door frame: 'door-head' (crack rises from the head corner) or 'door-side' / 'cupboard'
    const side = rng.sign();
    const head = fixture === 'door-head' ? cy + rng.range(10, 90) : cy - hh - 200;
    const arch = 72;
    const openX0 = side < 0 ? cx - hw - 270 : cx + hw - 370;
    const openX1 = openX0 + 640;
    const doorAlb = fixture === 'cupboard' ? null : mat.pick(['oak', 'blue', 'grey']);
    const grain = noise(c.matSeed ^ 31, [3, 120]);
    const grain2 = noise(c.matSeed ^ 32, [1.2, 40]);
    // leaf
    S.each(openX0 + arch - 6, head + arch - 6, openX1 - arch + 6, floorY, (x, y, i) => {
      let col;
      if (doorAlb === 'oak') col = mul(rgb(176, 132, 84), 1 + 0.12 * grain(x, y) + 0.05 * grain2(x, y));
      else if (doorAlb === 'blue') col = mul(rgb(70, 92, 120), 1 + 0.02 * grain2(x, y));
      else col = mul(rgb(150, 154, 150), 1 + 0.02 * grain2(x, y));
      S.set(i, col);
      S.hgt[i] = -6;
      S.gloss[i] = doorAlb === 'oak' ? 0.25 : 0.2;
    });
    // architrave (head + both jambs) with a moulded profile
    const archBox = (x0, y0, x1, y1) => {
      castShadow(S, L, (x, y) => sdBox(x, y, x0, y0, x1, y1), [x0, y0, x1, y1], 9, 7, 0.38);
      S.each(x0, y0, x1, y1, (x, y, i) => {
        const e = Math.min(x - x0, x1 - x, y - y0, y1 - y);
        S.set(i, mul(skirtC, 1 + 0.015 * mid(x, y)));
        S.hgt[i] = 4 + 8 * smooth(0, 10, e) - (e > 22 && e < 26 ? 2.5 : 0);
        S.gloss[i] = 0.3;
      });
    };
    archBox(openX0, head, openX1, head + arch);
    archBox(openX0, head, openX0 + arch, floorY);
    archBox(openX1 - arch, head, openX1, floorY);
    keepOut.push([openX0, head, openX1, S.h]);
    // door sign
    const signW = 230;
    const sx = (Math.max(openX0 + arch, cx - hw + 20) + Math.min(openX1 - arch, cx + hw - 20)) / 2 - signW / 2;
    const sy = Math.max(head + arch + 60, cy - 40);
    const sign = [sx, sy, sx + signW, sy + 92];
    if (fixture === 'door-head' || fixture === 'cupboard' || look.sign || rng() < 0.5) {
      const blue = fixture === 'cupboard' ? rgb(230, 190, 30) : look.sign ? rgb(46, 48, 52) : rgb(26, 82, 160);
      const ink = fixture === 'cupboard' ? rgb(20, 20, 20) : rgb(250, 250, 250);
      castShadow(S, L, (x, y) => sdBox(x, y, ...sign, 6), sign, 2, 3, 0.35);
      raisedBox(S, ...sign, { r: 6, h: 1.2, bevel: 1, color: blue, gloss: 0.3 });
      const [l1, l2] = look.sign ? look.sign.split('|') : fixture === 'cupboard' ? ['ELECTRICAL', 'CUPBOARD'] : ['FIRE DOOR', 'KEEP SHUT'];
      drawText(S, l1, sx + (signW - textWidth(l1, 26)) / 2, sy + 14, 26, ink, { depth: 0 });
      drawText(S, l2, sx + (signW - textWidth(l2, 26)) / 2, sy + 52, 26, ink, { depth: 0 });
    }
    if (fixture === 'door-head') {
      start = side < 0 ? [openX1 + 3, head + 6] : [openX0 - 3, head + 6];
      angle = side < 0 ? -dr.range(0.6, 0.95) : Math.PI + dr.range(0.6, 0.95);
      length = dr.range(290, 340);
    } else {
      start = side < 0 ? [openX1 + 3, cy - dr.range(80, 160)] : [openX0 - 3, cy - dr.range(80, 160)];
      angle = side < 0 ? dr.range(0.25, 0.6) : Math.PI - dr.range(0.25, 0.6);
      length = dr.range(380, 440);
    }
  }

  // --- the crack
  const main = crackPath(dr, start[0], start[1], angle, length, crackStyle === 'joint' ? { wander: 0.12, jitter: 1.2 } : {});
  const paths = [{ pts: main, w0: crackStyle === 'joint' ? 6 : 6.5, w1: crackStyle === 'joint' ? 2.4 : 1.6 }];
  for (const f of crackStyle === 'joint' ? [0.5] : [0.3, 0.55, 0.75]) {
    const p = main[Math.floor(main.length * f)];
    paths.push({ pts: crackPath(dr, p[0], p[1], angle + dr.sign() * dr.range(0.5, 1.0), dr.range(50, 130), { step: 3 }), w0: 2.6, w1: 0.8 });
  }
  const field = crackField(paths, 70);
  const cbox = [field.x0, field.y0, field.x0 + field.bw, field.y0 + field.bh];

  // --- asset plate: beside the crack, clear of fixtures
  const plateW = textWidth(c.tag, 34) + 62;
  const cand = [
    [cbox[2] - 30, start[1] - 150],
    [cbox[0] - plateW - 10, cbox[1] + 40],
    [cbox[2] - 20, cbox[3] - 140],
    [start[0] - plateW / 2, cbox[1] - 120],
    [cx - plateW / 2, cy - hh + 90],
    [cx + 120, cy + 60],
  ];
  const plateH = 64;
  const inFrame = ([x, y]) => x > cx - hw + 30 && x + plateW < cx + hw - 30 && y > cy - hh + 40 && y + plateH < skirtTop - 25;
  const hits = ([x, y], b, m = 14) => x < b[2] + m && x + plateW > b[0] - m && y < b[3] + m && y + plateH > b[1] - m;
  const crackHit = ([x, y]) => {
    for (let yy = y - 18; yy < y + plateH + 18; yy += 6) for (let xx = x - 18; xx < x + plateW + 18; xx += 6) if (field.at(Math.round(xx), Math.round(yy)) < 4) return true;
    return false;
  };
  const spot = cand.find((p) => inFrame(p) && !keepOut.some((b) => hits(p, b)) && !crackHit(p)) || cand.find((p) => inFrame(p) && !crackHit(p)) || cand[4];

  paintWallDefect(S, c, field, paths, paint, dr);
  assetPlate(S, L, spot[0], spot[1], c.tag, { capH: 34, style: 'traffolyte' });

  const mid2 = main[Math.floor(main.length / 2)];
  return {
    view: {
      cx: clamp((mid2[0] + cx) / 2, cx - 120, cx + 120),
      cy: clamp((mid2[1] + cy) / 2, cy - 90, cy + 90),
      span: 1080 + rng.range(-40, 60),
      tv: rng.range(-0.05, 0.05),
      th: rng.range(-0.09, 0.09),
      roll: rng.range(-1.2, 1.2),
    },
  };
}

function paintWallDefect(S, c, field, paths, paint, dr) {
  const state = c.state;
  if (state === 'clean') return;
  const n = fbm(c.defectSeed ^ 3, 14, 2);
  const chip = mix(paint, rgb(236, 232, 224), 0.6);
  if (state === 'defect' || state === 'still') {
    paintCrack(S, field, { depth: 3.2, lip: 2.4, chipColor: chip, seed: c.defectSeed });
    // flakes of paint lifted along the crack
    const main = paths[0].pts;
    for (let k = 0; k < 5; k++) {
      const p = main[Math.floor(dr.range(0.05, 0.6) * main.length)];
      const r = dr.range(3, 7);
      const ox = p[0] + dr.range(-6, 6);
      const oy = p[1] + dr.range(-6, 6);
      S.each(ox - r - 2, oy - r - 2, ox + r + 2, oy + r + 2, (x, y, i) => {
        const d = Math.hypot(x - ox, y - oy) / (r * (1 + 0.3 * n(x * 3, y * 3)));
        if (d < 1) {
          S.blend(i, mix(paint, rgb(224, 218, 206), 0.6), 0.6 * (1 - d * d));
          S.hgt[i] -= 0.6 * (1 - d);
        }
      });
    }
  }
  if (state === 'still') {
    // a quick dab of paint over the top half: the crack shows straight through it
    const main = paths[0].pts;
    const part = main.slice(0, Math.floor(main.length * 0.5));
    const pf = crackField([{ pts: part, w0: 1, w1: 1 }], 50);
    const edge = noise(c.defectSeed ^ 9, 9);
    const fresh = mix(paint, rgb(250, 250, 248), 0.22);
    S.each(pf.x0, pf.y0, pf.x0 + pf.bw, pf.y0 + pf.bh, (x, y, i) => {
      const d = pf.sd[(y - pf.y0) * pf.bw + (x - pf.x0)] - 26 - 7 * edge(x, y);
      if (d > 3) return;
      const a = 1 - smooth(-6, 3, d);
      const inCrack = field.at(x, y) < 0.6;
      S.blend(i, inCrack ? mix(fresh, rgb(70, 64, 58), 0.55) : fresh, a * 0.88);
      S.gloss[i] = 0.12 * a + S.gloss[i] * (1 - a);
    });
  }
  if (state === 'repaired' || state === 'repaired2') {
    // filled and sanded along the crack (smooth, no roller texture), then a rectangle of fresh,
    // slightly whiter paint rolled over the area
    const pf = crackField(paths.map((p) => ({ ...p, w0: 1, w1: 1 })), 90);
    const edge = noise(c.defectSeed ^ 7, 16);
    const fresh = mix(paint, rgb(250, 251, 253), 0.14);
    const x0 = pf.x0 + 30;
    const y0 = pf.y0 + 30;
    const x1 = pf.x0 + pf.bw - 30;
    const y1 = Math.min(pf.y0 + pf.bh - 30, (S.wallBottom ?? S.h) - 2);
    S.each(x0 - 20, y0 - 20, x1 + 20, y1 + 20, (x, y, i) => {
      const d = pf.at(x, y) - 24 - 8 * edge(x, y);
      if (d < 4) {
        const a = 1 - smooth(-6, 4, d);
        S.hgt[i] -= a * 0.85 * (S.fine ? S.fine(x, y) : 0);
      }
      const r = sdBox(x, y, x0, y0, x1, y1, 10) + 6 * edge(x * 0.5, y * 3);
      const a = (1 - smooth(-8, 3, r)) * (y < (S.wallBottom ?? S.h) ? 1 : 0);
      if (a <= 0) return;
      S.blend(i, fresh, a * 0.85);
      S.gloss[i] = S.gloss[i] * (1 - a) + 0.1 * a; // fresh eggshell sheen
    });
  }
}

// ---------------------------------------------------------------------------------------------

function ceilingScene(S, c) {
  const rng = rngFrom(c.seed);
  const mat = rngFrom(c.matSeed);
  const L = c.light;
  const look = c.look || {};
  const { cx, cy, hw, hh } = FRAME;
  const s = mat.int(300, 330); // 600 mm tile
  const gw = 14;
  const offX = cx - s * rng.range(0.15, 0.85);
  const offY = cy - s * rng.range(0.15, 0.85);
  const cellOf = (x, y) => [Math.floor((x - offX) / s), Math.floor((y - offY) / s)];
  const cellBox = (i, j) => [offX + i * s, offY + j * s, offX + (i + 1) * s, offY + (j + 1) * s];
  const age = mat.range(0.02, 0.07);
  const tileBase = mix(rgb(238, 236, 230), rgb(212, 200, 168), age * 6);
  const tint = (i, j) => 1 + 0.025 * hash2(i, j, c.seed);
  const fiss = noise(c.matSeed ^ 41, 5);
  const fiss2 = noise(c.matSeed ^ 42, [3, 9]);
  const pin = noise(c.matSeed ^ 43, 1.3);
  const big = fbm(c.matSeed ^ 44, 220, 2);
  const freshTiles = new Set();

  const dr = rngFrom(c.defectSeed);
  // fixtures: light panel and an air diffuser in cells around the view centre
  const [ci, cj] = cellOf(cx, cy);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  // stain cell near the view centre; the light right next to it when the ticket says so
  const stainCell = cellOf(cx + dr.range(-130, 130), cy + dr.range(-40, 120));
  const nearLight = look.near === 'light';
  const lightCell = nearLight ? [stainCell[0] + rng.sign(), stainCell[1] + rng.pick([0, -1])] : [stainCell[0] + rng.pick([-2, 2]), stainCell[1] - 1];
  let ventCell = [lightCell[0] + (lightCell[0] > stainCell[0] ? 1 : -1) * rng.pick([1, 2]), lightCell[1] + rng.pick([1, 2])];
  if (look.near === 'vent') ventCell = [stainCell[0] + rng.sign(), stainCell[1] - 1];
  if (same(ventCell, stainCell) || same(ventCell, lightCell)) ventCell = [ventCell[0] + 3, ventCell[1]];
  const big2 = look.large === true;
  if (c.state === 'repaired' || c.state === 'repaired2') {
    freshTiles.add(stainCell.join());
    if (big2) freshTiles.add([stainCell[0] + 1, stainCell[1]].join());
  }

  S.each(0, 0, S.w, S.h, (x, y, i) => {
    const [ti, tj] = cellOf(x, y);
    const lx = x - offX - ti * s;
    const ly = y - offY - tj * s;
    const fresh = freshTiles.has(`${ti},${tj}`);
    // a new tile of the same range: whiter than the aged ones, same speckle, not a different product
    const base = fresh ? mix(tileBase, rgb(246, 246, 243), 0.6) : mul(tileBase, tint(ti, tj));
    const f = fiss(x + (fresh ? 977 : 0), y) * 0.6 + fiss2(x, y + (fresh ? 311 : 0)) * 0.4;
    const pit = f > 0.38 ? (f - 0.38) * 2.2 : 0;
    const p = pin(x, y) > 0.82 ? 0.5 : 0;
    S.set(i, mul(base, (1 - 0.32 * pit - 0.18 * p) * (1 + 0.03 * big(x, y))));
    // tegular edge: the tile face steps down to the grid
    const e = Math.min(lx, ly, s - lx, s - ly);
    S.hgt[i] = -0.8 * pit - 0.4 * p + 3 * smooth(gw / 2, gw / 2 + 7, e);
    S.gloss[i] = 0;
  });
  // T-bar grid
  for (let i = -3; i < 10; i++) {
    const gx = offX + i * s;
    S.each(gx - gw / 2, 0, gx + gw / 2, S.h, (x, y, k) => {
      const u = Math.abs(x - gx);
      S.set(k, rgb(236, 236, 234));
      S.hgt[k] = 6 - (u < 1.5 ? 2.5 : 0) - 2 * smooth(gw / 2 - 2, gw / 2, u);
      S.gloss[k] = 0.25;
    });
    const gy = offY + i * s;
    S.each(0, gy - gw / 2, S.w, gy + gw / 2, (x, y, k) => {
      const u = Math.abs(y - gy);
      S.set(k, rgb(236, 236, 234));
      S.hgt[k] = 6 - (u < 1.5 ? 2.5 : 0) - 2 * smooth(gw / 2 - 2, gw / 2, u);
      S.gloss[k] = 0.25;
    });
  }
  // LED panel
  {
    const [x0, y0, x1, y1] = cellBox(...lightCell);
    S.each(x0 + gw / 2, y0 + gw / 2, x1 - gw / 2, y1 - gw / 2, (x, y, i) => {
      const e = Math.min(x - x0, y - y0, x1 - x, y1 - y) - gw / 2;
      if (e < 12) {
        S.set(i, rgb(226, 228, 230));
        S.hgt[i] = 4;
        S.metal[i] = 0.3;
        S.gloss[i] = 0.3;
      } else {
        S.set(i, rgb(250, 250, 252));
        S.hgt[i] = 2;
        S.emit[i] = 1.6 + 0.12 * smooth(12, 60, e);
      }
    });
  }
  // square ceiling diffuser
  {
    const [x0, y0, x1, y1] = cellBox(...ventCell);
    const m = 26;
    const vx0 = x0 + m;
    const vy0 = y0 + m;
    const vs = s - 2 * m;
    S.each(vx0, vy0, vx0 + vs, vy0 + vs, (x, y, i) => {
      const e = Math.min(x - vx0, y - vy0, vx0 + vs - x, vy0 + vs - y);
      const ring = e / (vs / 2);
      const band = (ring * 5) % 1;
      S.set(i, ring > 0.86 ? rgb(30, 32, 34) : band < 0.68 ? rgb(232, 233, 234) : rgb(70, 72, 76));
      S.hgt[i] = 10 - ring * 6 + (band < 0.68 ? band * 6 : 0);
      S.gloss[i] = 0.2;
    });
  }
  // sprinkler head + smoke detector
  {
    const [x0, y0] = cellBox(lightCell[0] + (lightCell[0] > ci ? -1 : 1), lightCell[1] + 1);
    const sx = x0 + s * 0.5;
    const sy = y0 + s * 0.5;
    if (!same(cellOf(sx, sy), stainCell)) {
      raisedBox(S, sx - 22, sy - 22, sx + 22, sy + 22, { r: 22, h: 4, bevel: 8, color: rgb(200, 202, 206), gloss: 0.7, metal: 0.9 });
      raisedBox(S, sx - 7, sy - 7, sx + 7, sy + 7, { r: 7, h: 9, bevel: 4, color: rgb(200, 40, 34), gloss: 0.9 });
    }
  }

  // stain (water) in stainCell: tide rings, darker edge
  const [sx0, sy0, sx1, sy1] = cellBox(...stainCell);
  const scx = sx0 + s * dr.range(0.4, 0.6) + (big2 ? s * 0.5 : 0);
  const scy = sy0 + s * dr.range(0.4, 0.6);
  const R = s * (big2 ? dr.range(0.62, 0.72) : dr.range(0.32, 0.4)) * (c.state === 'still' ? 1.12 : 1);
  if (['defect', 'still', 'recurred'].includes(c.state)) {
    const harm = Array.from({ length: 6 }, (_, k) => ({ f: k + 2, p: dr() * 6.28, a: dr.range(0.03, 0.09) }));
    const mott = fbm(c.defectSeed ^ 5, 26, 3);
    const rings = [1, dr.range(0.8, 0.88)];
    S.each(scx - R * 1.5, scy - R * 1.5, scx + R * 1.5, scy + R * 1.5, (x, y, i) => {
      const ang = Math.atan2(y - scy, x - scx);
      let rr = R;
      for (const h of harm) rr *= 1 + h.a * Math.sin(h.f * ang + h.p);
      const d = Math.hypot(x - scx, y - scy) / rr + 0.06 * mott(x, y);
      if (d > 1.06) return;
      let a = d < 1 ? 0.26 + 0.16 * mott(x * 1.7, y * 1.7) + 0.22 * smooth(0.4, 1, d) : 0;
      a += 0.5 * Math.exp(-(((d - rings[0]) / 0.035) ** 2)) + 0.14 * Math.exp(-(((d - rings[1]) / 0.03) ** 2));
      const onGrid = S.hgt[i] > 5;
      S.tint(i, [0.62, 0.44, 0.22], clamp(a) * (onGrid ? 0.5 : 0.85));
      if (d < 0.5) S.hgt[i] -= 1.5 * (0.5 - d); // slight sag where it soaked
    });
  }
  // asset label stuck on a plain tile next to the stain
  const lw = textWidth(c.tag, 30) + 30;
  const lh = 30 * 1.84 + 30 * 0.62;
  const spots = [[1, 0], [-1, 0], [0, 1], [1, 1], [-1, 1], [0, -1], [1, -1], [-1, -1]]
    .map(([a, b]) => [stainCell[0] + a, stainCell[1] + b])
    .filter((cell) => !same(cell, lightCell) && !same(cell, ventCell) && !(big2 && same(cell, [stainCell[0] + 1, stainCell[1]])))
    .map((cell) => {
      const [x0, y0] = cellBox(...cell);
      return [x0 + (s - lw) / 2, y0 + s * 0.3];
    });
  const spot = spots.find(([x, y]) => x > cx - hw + 20 && x + lw < cx + hw - 20 && y > cy - hh + 20 && y + lh < cy + hh - 20) || spots[0];
  assetPlate(S, L, spot[0], spot[1], c.tag, { capH: 30, style: 'label' });

  return {
    view: {
      cx: clamp((scx + cx) / 2, cx - 120, cx + 120),
      cy: clamp((scy + cy) / 2, cy - 90, cy + 90),
      span: 1100 + rng.range(-30, 60),
      tv: rng.range(0.14, 0.24),
      th: rng.range(-0.06, 0.06),
      roll: rng.range(-2, 2),
    },
    pools: [{ x: (cellBox(...lightCell)[0] + cellBox(...lightCell)[2]) / 2, y: (cellBox(...lightCell)[1] + cellBox(...lightCell)[3]) / 2, r: s * 1.6, k: 0.32 }],
  };
}

// ---------------------------------------------------------------------------------------------

const FLOORS = {
  quarry: { base: rgb(150, 72, 52), size: 200, grout: rgb(80, 74, 70), gloss: 0.12, speck: 0.05 },
  porcelain: { base: rgb(206, 196, 178), size: 250, grout: rgb(140, 132, 120), gloss: 0.45, speck: 0.04 },
  granite: { base: rgb(96, 96, 98), size: 300, grout: rgb(64, 64, 66), gloss: 0.5, speck: 0.14 },
  white: { base: rgb(226, 228, 228), size: 170, grout: rgb(170, 170, 166), gloss: 0.55, speck: 0.02 },
  large: { base: rgb(188, 186, 182), size: 380, grout: rgb(128, 126, 122), gloss: 0.4, speck: 0.05 },
  safety: { base: rgb(124, 128, 126), size: 240, grout: rgb(84, 86, 86), gloss: 0.1, speck: 0.09 },
};

function tileScene(S, c) {
  const rng = rngFrom(c.seed);
  const mat = rngFrom(c.matSeed);
  const L = c.light;
  const look = c.look || {};
  const F = FLOORS[look.floor] || mat.pick(Object.values(FLOORS));
  const { cx, cy, hw, hh } = FRAME;
  const t = Math.round(F.size * mat.range(0.95, 1.05));
  const g = 7;
  const offX = cx - t * rng.range(0.1, 0.9);
  const offY = cy - t * rng.range(0.1, 0.9);
  const cellOf = (x, y) => [Math.floor((x - offX) / t), Math.floor((y - offY) / t)];
  const speck = noise(c.matSeed ^ 51, 1.6);
  const speck2 = noise(c.matSeed ^ 52, 3.5);
  const cloud = fbm(c.matSeed ^ 53, 60, 3);
  const dirt = fbm(c.seed ^ 54, 260, 3);
  const groutN = noise(c.seed ^ 55, 2);
  const dr = rngFrom(c.defectSeed);
  const [di, dj] = cellOf(cx + dr.range(-0.4, 0.4) * t, cy + dr.range(0.15, 0.55) * t);
  const fresh = c.state === 'repaired' || c.state === 'repaired2';
  const tileTint = (i, j) => (i === di && j === dj && fresh ? 1.07 : 1 + 0.035 * hash2(i, j, c.matSeed));
  const tilt = (i, j, k) => 0.006 * hash2(i, j, c.seed ^ (k ? 77 : 78));

  S.each(0, 0, S.w, S.h, (x, y, k) => {
    const [i, j] = cellOf(x, y);
    const lx = x - offX - i * t;
    const ly = y - offY - j * t;
    const e = Math.min(lx, ly, t - lx, t - ly);
    const isNew = fresh && i === di && j === dj;
    const traffic = 0.1 * dirt(x, y);
    if (e < g / 2) {
      const gc = isNew ? mix(F.grout, rgb(200, 198, 192), 0.45) : F.grout;
      S.set(k, mul(gc, 1 + 0.12 * groutN(x, y) - (isNew ? 0 : traffic)));
      S.hgt[k] = -2.5;
      S.gloss[k] = 0;
      return;
    }
    const sp = speck(x + (isNew ? 500 : 0), y);
    const sp2 = speck2(x, y + (isNew ? 300 : 0));
    let col = mul(F.base, tileTint(i, j) * (1 + 0.05 * cloud(x, y)));
    if (sp > 0.55) col = mul(col, 1 - F.speck * 3 * (sp - 0.55) * 2);
    if (sp2 < -0.6) col = mul(col, 1 + F.speck * 1.5);
    if (!isNew) col = mul(col, 1 - Math.max(0, traffic));
    S.set(k, col);
    S.hgt[k] = 1.5 * smooth(g / 2, g / 2 + 4, e) + lx * tilt(i, j, 0) * t * 0.02 + ly * tilt(i, j, 1) * t * 0.02;
    S.gloss[k] = F.gloss * (isNew ? 1.15 : 1 - 0.5 * clamp(dirt(x, y) * 2));
  });

  // a feature along the far edge of the view
  const edge = look.edge || rng.pick(['drain', 'threshold', 'none']);
  const ey = cy - hh + rng.range(30, 90);
  if (edge === 'mat') {
    const coir = noise(c.seed ^ 56, [1.2, 6]);
    const coir2 = noise(c.seed ^ 57, 9);
    castShadow(S, L, (x, y) => sdBox(x, y, -50, -50, S.w + 50, ey + 160), [0, 0, S.w, ey + 160], 3, 4, 0.3);
    S.each(0, 0, S.w, ey + 160, (x, y, i) => {
      const fr = y > ey + 134;
      S.set(i, fr ? rgb(178, 180, 184) : mul(rgb(124, 92, 58), 1 + 0.25 * coir(x, y) + 0.1 * coir2(x, y)));
      S.hgt[i] = fr ? 4 + (y > ey + 150 ? -1 : 0) : 5 + 1.6 * coir(x, y);
      S.metal[i] = fr ? 0.8 : 0;
      S.gloss[i] = fr ? 0.5 : 0;
    });
  } else if (edge === 'hazard') {
    S.each(0, ey + 40, S.w, ey + 140, (x, y, i) => {
      const stripe = Math.floor((x + y) / 50) % 2 === 0;
      const wear = dirt(x * 3, y * 3) > 0.25 ? 0.4 : 1;
      S.blend(i, stripe ? rgb(232, 190, 20) : rgb(28, 28, 28), 0.92 * wear);
      S.gloss[i] = 0.2;
      S.hgt[i] += 0.4;
    });
  } else if (edge === 'sill' || edge === 'threshold') {
    const h = edge === 'sill' ? 120 : 70;
    S.each(0, ey, S.w, ey + h, (x, y, i) => {
      const groove = Math.floor((y - ey) / 9) % 2 === 0;
      S.set(i, edge === 'sill' ? rgb(176, 178, 182) : rgb(190, 184, 170));
      S.hgt[i] = 3 + (groove ? 1.5 : -1);
      S.metal[i] = 0.85;
      S.gloss[i] = 0.55;
    });
    if (edge === 'sill') {
      S.each(0, 0, S.w, ey - 2, (x, y, i) => {
        S.set(i, rgb(150, 154, 160));
        S.metal[i] = 0.85;
        S.gloss[i] = 0.5;
        S.hgt[i] = 4;
      });
    }
  } else if (edge === 'drain') {
    const dx = cx + rng.sign() * rng.range(260, 380);
    const dy = cy + hh - rng.range(140, 220);
    const box = [dx - 70, dy - 70, dx + 70, dy + 70];
    raisedBox(S, ...box, { r: 4, h: 1, bevel: 2, color: rgb(170, 172, 176), gloss: 0.6, metal: 0.85 });
    for (let k = -50; k <= 50; k += 14) S.each(dx + k - 3, dy - 52, dx + k + 3, dy + 52, (x, y, i) => {
      S.set(i, rgb(22, 22, 24));
      S.hgt[i] = -4;
      S.metal[i] = 0;
    });
  }

  // defect in tile (di, dj)
  const x0 = offX + di * t + g / 2;
  const y0 = offY + dj * t + g / 2;
  const sz = t - g;
  if (['defect', 'still', 'recurred'].includes(c.state)) {
    const ix = x0 + sz * dr.range(0.35, 0.65);
    const iy = y0 + sz * dr.range(0.35, 0.65);
    const inTile = ([x, y]) => x > x0 + 1 && x < x0 + sz - 1 && y > y0 + 1 && y < y0 + sz - 1;
    const rays = dr.int(5, 7);
    const paths = [];
    for (let k = 0; k < rays; k++) {
      const a = (k / rays) * Math.PI * 2 + dr.range(-0.35, 0.35);
      const pts = crackPath(dr, ix, iy, a, sz, { step: 3, wander: 0.25, jitter: 0.6 });
      const cut = pts.findIndex((p) => !inTile(p));
      paths.push({ pts: pts.slice(0, cut < 0 ? pts.length : Math.max(2, cut)), w0: 4.6, w1: 2.6 });
    }
    const field = crackField(paths, 6);
    // missing corner: the adhesive bed shows, with trowel ridges
    const cornerX = dr() < 0.5 ? 0 : 1;
    const cornerY = dr() < 0.5 ? 0 : 1;
    const ca = sz * dr.range(0.5, 0.64);
    const cb = sz * dr.range(0.46, 0.6);
    const jag = noise(c.defectSeed ^ 8, 7);
    const inChunk = (x, y) => {
      const u = cornerX ? x0 + sz - x : x - x0;
      const v = cornerY ? y0 + sz - y : y - y0;
      if (u < -g || v < -g) return -1;
      return 1 - (u / ca + v / cb + 0.12 * jag(x, y));
    };
    const filled = c.state === 'still';
    S.each(x0 - g, y0 - g, x0 + sz + g, y0 + sz + g, (x, y, i) => {
      const m = inChunk(x, y);
      if (m > 0) {
        if (filled) {
          // bodged with grey filler, the crack lines still visible
          S.set(i, mul(rgb(150, 148, 142), 1 + 0.08 * jag(x * 3, y * 3)));
          S.hgt[i] = -0.8;
          S.gloss[i] = 0;
        } else {
          const ridge = Math.sin((x * 0.7 + y * 0.7) * 0.22 + 2 * jag(x * 0.5, y * 0.5));
          const depthShade = smooth(0, 0.25, m); // darker right under the broken edge
          S.set(i, mul(rgb(112, 108, 100), (0.55 + 0.45 * depthShade) * (1 + 0.1 * ridge + 0.08 * jag(x * 4, y * 4))));
          S.hgt[i] = -7 + 1.2 * ridge;
          S.gloss[i] = 0;
          S.metal[i] = 0;
        }
      } else if (m > -0.04 && !filled) {
        S.blend(i, rgb(60, 56, 52), 0.6); // broken edge
      }
    });
    if (filled) {
      paintCrack(S, field, { core: rgb(120, 118, 112), depth: 0.6, lip: 1.5, k: 0.9, seed: c.defectSeed });
    } else {
      paintCrack(S, field, { core: rgb(36, 34, 32), depth: 2.5, lip: 2, chipColor: mix(F.base, rgb(240, 236, 228), 0.5), seed: c.defectSeed });
      // loose shards near the hole
      for (let k = 0; k < 4; k++) {
        const px = (cornerX ? x0 + sz - ca * 0.4 : x0 + ca * 0.4) + dr.range(-30, 30);
        const py = (cornerY ? y0 + sz - cb * 0.4 : y0 + cb * 0.4) + dr.range(-30, 30);
        const r = dr.range(5, 11);
        const rot = dr() * 3;
        const sdf = (x, y) => {
          const u = (x - px) * Math.cos(rot) + (y - py) * Math.sin(rot);
          const v = -(x - px) * Math.sin(rot) + (y - py) * Math.cos(rot);
          return Math.max(Math.abs(u) - r, Math.abs(v) - r * 0.6, Math.abs(u + v) - r * 1.1);
        };
        castShadow(S, L, sdf, [px - r, py - r, px + r, py + r], 4, 2, 0.5);
        S.each(px - r - 2, py - r - 2, px + r + 2, py + r + 2, (x, y, i) => {
          const d = sdf(x, y);
          if (d < 0) {
            S.set(i, mul(F.base, 0.95));
            S.hgt[i] = 3;
            S.gloss[i] = F.gloss;
          } else if (d < 1.2) S.blend(i, rgb(50, 48, 46), 0.7);
        });
      }
    }
  } else if (fresh) {
    // grout haze on the new tile
    const haze = fbm(c.defectSeed ^ 4, 40, 2);
    S.each(x0, y0, x0 + sz, y0 + sz, (x, y, i) => {
      const a = clamp(haze(x, y) * 0.5 + 0.1) * 0.22;
      S.blend(i, rgb(230, 228, 222), a);
    });
  }

  // floor marker with the asset number, nearer the camera than the defect; its own RNG, because the
  // defect drawing above uses dr only in some states and the plate must not move between visits (#53)
  const plateW = textWidth(c.tag, 34) + 62;
  const pr = rngFrom((c.defectSeed ^ 0x0b1a7e) >>> 0);
  const px = clamp(x0 + sz / 2 - plateW / 2 + pr.sign() * pr.range(40, 140), cx - hw + 40, cx + hw - plateW - 40);
  const py = clamp(y0 + sz + 50, cy + 40, cy + hh - 110);
  assetPlate(S, L, px, py, c.tag, { capH: 34, style: 'yellow' });

  // reflections of ceiling lights in the glaze (in floor space)
  const lights = Array.from({ length: 3 }, () => ({ x: cx + rng.range(-hw, hw), y: cy + rng.range(-hh * 1.1, hh * 0.2), rx: rng.range(60, 120), ry: rng.range(140, 260) }));
  S.env = (x, y) => {
    let v = 0;
    for (const l of lights) v += Math.exp(-(((x - l.x) / l.rx) ** 2) - ((y - l.y) / l.ry) ** 2);
    return 0.12 + 1.4 * v;
  };
  return {
    view: {
      cx: clamp((x0 + sz / 2 + cx) / 2, cx - 120, cx + 120),
      cy: clamp(y0 + sz / 2 + 40, cy - 90, cy + 140),
      span: 1080 + rng.range(-30, 60),
      tv: rng.range(0.2, 0.3),
      th: rng.range(-0.05, 0.05),
      roll: rng.range(-2, 2),
    },
  };
}

// ---------------------------------------------------------------------------------------------

const PIPES = {
  chw: { color: rgb(44, 112, 84), r: 52, label: 'CHW RETURN', labelBg: rgb(46, 120, 196), labelInk: rgb(250, 250, 250), gloss: 0.4, metal: 0 },
  lthw: { color: rgb(168, 44, 30), r: 46, label: 'LTHW FLOW', labelBg: rgb(236, 120, 30), labelInk: rgb(20, 20, 20), gloss: 0.4, metal: 0 },
  dcw: { color: rgb(196, 118, 72), r: 26, label: 'DCW', labelBg: rgb(40, 140, 70), labelInk: rgb(250, 250, 250), gloss: 0.7, metal: 0.75 },
  cnd: { color: rgb(150, 152, 156), r: 30, label: 'CONDENSATE', labelBg: rgb(240, 240, 236), labelInk: rgb(20, 20, 20), gloss: 0.3, metal: 0 },
};

function pipeScene(S, c) {
  const rng = rngFrom(c.seed);
  const mat = rngFrom(c.matSeed);
  const L = c.light;
  const look = c.look || {};
  const P = PIPES[look.pipe] || mat.pick(Object.values(PIPES));
  const { cx, cy, hw, hh } = FRAME;
  const wallC = mat.pick([rgb(206, 204, 196), rgb(196, 198, 194), rgb(214, 208, 194)]);
  const bw = 300;
  const bh = 146;
  const bx = rng.range(0, bw);
  const by = rng.range(0, bh);
  const floorY = cy + hh - rng.int(90, 150);
  const rough = fbm(c.matSeed ^ 61, 3, 3);
  const blotch = fbm(c.seed ^ 62, 120, 3);
  const pores = noise(c.matSeed ^ 63, 1.4);
  // painted blockwork
  S.each(0, 0, S.w, floorY, (x, y, i) => {
    const row = Math.floor((y - by) / bh);
    const ox = row % 2 ? bw / 2 : 0;
    const lx = (((x - bx - ox) % bw) + bw) % bw;
    const ly = (((y - by) % bh) + bh) % bh;
    const e = Math.min(lx, ly, bw - lx, bh - ly);
    const joint = e < 5;
    S.set(i, mul(wallC, (joint ? 0.9 : 1) * (1 + 0.04 * blotch(x, y) + 0.03 * hash2(Math.floor((x - bx - ox) / bw), row, c.seed))));
    S.hgt[i] = (joint ? -2.5 * (1 - e / 5) : 0) + 0.9 * rough(x, y) - (pores(x, y) > 0.7 ? 1 : 0);
    S.gloss[i] = 0.06;
  });
  // floor: painted concrete
  const fl = fbm(c.matSeed ^ 64, 90, 3);
  const flC = mat.pick([rgb(120, 136, 124), rgb(132, 132, 128), rgb(150, 112, 92)]);
  S.each(0, floorY, S.w, S.h, (x, y, i) => {
    S.set(i, mul(flC, 1 + 0.08 * fl(x, y)));
    S.hgt[i] = 0.3 * rough(x, y);
    S.gloss[i] = 0.3;
    S.shad[i] *= 0.7 + 0.3 * smooth(0, 50, y - floorY);
  });
  S.each(0, floorY - 30, S.w, floorY, (x, y, i) => (S.shad[i] *= 0.85 + 0.15 * smooth(0, 30, floorY - y)));

  const r = Math.round(P.r * mat.range(0.95, 1.05));
  const py = cy - rng.range(60, 150);
  const standoff = r + 40;
  const jx = cx + rng.range(-160, 160);
  const dr = rngFrom(c.defectSeed);
  const leakAtValve = look.leak === 'valve';
  const vx = leakAtValve ? jx : jx + rng.sign() * rng.range(300, 360);
  const paintN = fbm(c.seed ^ 65, 20, 2);

  // insulated pipe with aluminium cladding (above)
  const r2 = rng.int(56, 72);
  const py2 = py - r - rng.range(110, 160) - r2;
  const crinkle = noise(c.seed ^ 66, [5, 30]);
  castShadow(S, L, (x, y) => Math.abs(y - py2) - r2, [0, py2 - r2, S.w, py2 + r2], r2 + 50, 18, 0.4);
  S.each(0, py2 - r2, S.w, py2 + r2, (x, y, i) => {
    const dy = y - py2;
    const hh2 = Math.sqrt(Math.max(0, r2 * r2 - dy * dy));
    S.set(i, mul(rgb(190, 192, 196), 1 + 0.05 * crinkle(x, y)));
    S.hgt[i] = 50 + hh2 + 0.8 * crinkle(x, y) - ((x + 40) % 900 < 6 ? 3 : 0);
    S.metal[i] = 0.75;
    S.gloss[i] = 0.45;
  });
  // unistrut brackets from above
  const brackets = [];
  for (let x = jx - 470 + rng.range(-40, 40); x < S.w; x += rng.range(420, 480)) if (Math.abs(x - jx) > 150 && Math.abs(x - vx) > 110) brackets.push(x);
  const galv = noise(c.seed ^ 67, 6);
  for (const x of brackets) {
    const box = [x - 21, -20, x + 21, py + r + 26];
    castShadow(S, L, (px, pyy) => sdBox(px, pyy, ...box), box, 30, 10, 0.4);
    raisedBox(S, ...box, { r: 2, h: 30, bevel: 4, alb: (px, pyy) => mul(rgb(168, 170, 172), 1 + 0.08 * galv(px, pyy)), gloss: 0.3, metal: 0.7 });
    S.each(x - 6, -20, x + 6, py + r + 20, (px, pyy, i) => {
      S.hgt[i] -= 6;
      S.tint(i, [0.55, 0.55, 0.56], 0.8);
    });
  }
  // main pipe
  castShadow(S, L, (x, y) => Math.abs(y - py) - r, [0, py - r, S.w, py + r], standoff, 14, 0.45);
  S.each(0, py - r, S.w, py + r, (x, y, i) => {
    const dy = y - py;
    const h = Math.sqrt(Math.max(0, r * r - dy * dy));
    S.set(i, mul(P.color, 1 + 0.03 * paintN(x, y)));
    S.hgt[i] = 40 + h;
    S.gloss[i] = P.gloss;
    S.metal[i] = P.metal;
  });
  // pipe clips at the brackets
  for (const x of brackets) {
    S.each(x - 14, py - r - 4, x + 14, py + r + 4, (px, pyy, i) => {
      const dy = pyy - py;
      const rr = r + 4;
      if (Math.abs(dy) > rr) return;
      S.set(i, rgb(176, 178, 180));
      S.hgt[i] = 42 + Math.sqrt(rr * rr - dy * dy);
      S.metal[i] = 0.8;
      S.gloss[i] = 0.5;
    });
  }
  // pipe ID label band with flow arrow
  const lx = jx + (vx > jx ? -1 : 1) * rng.range(250, 300) - 110;
  const lw = textWidth(P.label, Math.min(30, r * 0.75)) + 70;
  S.each(lx, py - r, lx + lw, py + r, (x, y, i) => {
    S.set(i, P.labelBg);
    S.gloss[i] = 0.35;
    S.metal[i] = 0;
  });
  const capL = Math.min(30, r * 0.75);
  drawText(S, P.label, lx + 14, py - capL / 2, capL, P.labelInk, { depth: 0 });
  S.each(lx + lw - 48, py - capL / 2, lx + lw - 12, py + capL / 2, (x, y, i) => {
    const u = (x - (lx + lw - 48)) / 36;
    if (Math.abs(y - py) <= (u < 0.5 ? capL * 0.18 : (1 - u) * capL)) S.blend(i, P.labelInk, 1);
  });

  // joint / coupling hardware by state
  const jointState = c.state;
  const flangeR = Math.round(r * 1.38);
  const flange = (col, { metal = 0, gloss = 0.3, rust = 0 } = {}) => {
    const rustN = fbm(c.defectSeed ^ 6, 6, 2);
    castShadow(S, L, (x, y) => sdBox(x, y, jx - 22, py - flangeR, jx + 22, py + flangeR, 4), [jx - 22, py - flangeR, jx + 22, py + flangeR], standoff + 10, 14, 0.4);
    S.each(jx - 22, py - flangeR, jx + 22, py + flangeR, (x, y, i) => {
      const dy = y - py;
      const h = Math.sqrt(Math.max(0, flangeR * flangeR - dy * dy));
      const gap = Math.abs(x - jx) < 2.5;
      S.set(i, gap ? rgb(20, 20, 20) : rust && rustN(x, y) > 0.1 - rust ? mix(col, rgb(120, 62, 28), 0.7) : col);
      S.hgt[i] = 40 + h + (Math.abs(x - jx) > 18 ? -3 : 0);
      S.metal[i] = gap ? 0 : metal;
      S.gloss[i] = gloss;
    });
    for (const yy of [py - flangeR * 0.72, py, py + flangeR * 0.72]) {
      for (const xx of [jx - 28, jx + 28]) raisedBox(S, xx - 8, yy - 8, xx + 8, yy + 8, { r: 3, h: 60 + flangeR * 0.6, bevel: 3, color: mix(col, rgb(90, 90, 90), 0.4), gloss: 0.4, metal: metal || 0.4 });
    }
  };
  const clamp2 = () => {
    // stainless repair clamp / coupling with two bolt lugs
    const cw = 64;
    castShadow(S, L, (x, y) => sdBox(x, y, jx - cw / 2, py - r - 8, jx + cw / 2, py + r + 8, 4), [jx - cw / 2, py - r, jx + cw / 2, py + r], standoff + 8, 14, 0.4);
    S.each(jx - cw / 2, py - r - 8, jx + cw / 2, py + r + 8, (x, y, i) => {
      const dy = y - py;
      const rr = r + 8;
      if (Math.abs(dy) > rr) return;
      const h = Math.sqrt(rr * rr - dy * dy);
      const rib = Math.abs(Math.abs(x - jx) - cw / 2 + 6) < 3;
      S.set(i, rib ? rgb(150, 152, 156) : rgb(206, 208, 212));
      S.hgt[i] = 42 + h + (rib ? 2 : 0);
      S.metal[i] = 0.95;
      S.gloss[i] = 0.85;
    });
    for (const yy of [py - r - 20]) raisedBox(S, jx - cw / 2 + 4, yy - 12, jx + cw / 2 - 4, yy + 12, { r: 3, h: 90, bevel: 3, color: rgb(196, 198, 202), gloss: 0.8, metal: 0.95 });
  };
  const grooved = () => {
    // grooved mechanical coupling, painted orange, two lugs
    const cw = 56;
    castShadow(S, L, (x, y) => sdBox(x, y, jx - cw / 2, py - r - 10, jx + cw / 2, py + r + 10, 6), [jx - cw / 2, py - r, jx + cw / 2, py + r], standoff + 10, 14, 0.4);
    S.each(jx - cw / 2, py - r - 10, jx + cw / 2, py + r + 10, (x, y, i) => {
      const dy = y - py;
      const rr = r + 10;
      if (Math.abs(dy) > rr) return;
      S.set(i, rgb(214, 96, 28));
      S.hgt[i] = 42 + Math.sqrt(rr * rr - dy * dy);
      S.metal[i] = 0;
      S.gloss[i] = 0.5;
    });
    for (const yy of [py - r - 22, py + r + 22]) raisedBox(S, jx - 22, yy - 12, jx + 22, yy + 12, { r: 4, h: 85, bevel: 3, color: rgb(206, 92, 26), gloss: 0.5 });
    for (const yy of [py - r - 22, py + r + 22]) raisedBox(S, jx - 7, yy - 18, jx + 7, yy + 18, { r: 3, h: 95, bevel: 2, color: rgb(190, 190, 196), gloss: 0.6, metal: 0.9 });
  };
  const valve = (shinyGland) => {
    // gate valve: body, bonnet, gland nut, handwheel
    const body = [vx - 46, py - r - 14, vx + 46, py + r + 14];
    castShadow(S, L, (x, y) => sdBox(x, y, ...body, 18), body, standoff + 20, 14, 0.45);
    raisedBox(S, ...body, { r: 18, h: 70, bevel: 16, color: rgb(58, 58, 62), gloss: 0.3, metal: 0.2 });
    const bonnet = [vx - 24, py - r - 120, vx + 24, py - r - 10];
    raisedBox(S, ...bonnet, { r: 6, h: 75, bevel: 10, color: rgb(62, 62, 66), gloss: 0.3, metal: 0.2 });
    const gland = [vx - 18, py - r - 150, vx + 18, py - r - 118];
    raisedBox(S, ...gland, { r: 3, h: 80, bevel: 4, color: shinyGland ? rgb(214, 176, 92) : rgb(108, 88, 56), gloss: shinyGland ? 0.8 : 0.3, metal: 0.9 });
    S.each(vx - 4, py - r - 230, vx + 4, py - r - 150, (x, y, i) => {
      S.set(i, rgb(170, 170, 176));
      S.hgt[i] = 80;
      S.metal[i] = 0.9;
      S.gloss[i] = 0.6;
    });
    // handwheel seen from the front: a red ring with spokes
    const wy = py - r - 236;
    const wr = 70;
    castShadow(S, L, (x, y) => Math.abs(Math.hypot(x - vx, y - wy) - wr) - 9, [vx - wr, wy - wr, vx + wr, wy + wr], 90, 12, 0.4);
    S.each(vx - wr - 12, wy - wr - 12, vx + wr + 12, wy + wr + 12, (x, y, i) => {
      const d = Math.hypot(x - vx, y - wy);
      const a = Math.atan2(y - wy, x - vx);
      const ring = Math.abs(d - wr) < 10;
      const spoke = d < wr && Math.min(...[0, 1, 2, 3, 4].map((k) => Math.abs(Math.sin(a - (k * 2 * Math.PI) / 5 - 0.3)) * d)) < 5;
      if (!ring && !spoke && d > 14) return;
      S.set(i, rgb(186, 32, 30));
      S.hgt[i] = 92 + (ring ? Math.sqrt(Math.max(0, 100 - (d - wr) ** 2)) : 3);
      S.gloss[i] = 0.5;
      S.metal[i] = 0;
    });
  };

  if (!leakAtValve) valve(false);
  const leakX = leakAtValve ? vx : jx;
  const leakTopY = leakAtValve ? py + r + 14 : py + flangeR;
  const leaking = ['defect', 'still', 'recurred'].includes(jointState);
  if (leakAtValve) {
    flange(mix(P.color, rgb(60, 60, 60), 0.3));
    valve(jointState === 'repaired' || jointState === 'repaired2');
  } else if (jointState === 'repaired' || jointState === 'recurred') clamp2();
  else if (jointState === 'repaired2') grooved();
  else flange(mix(P.color, rgb(70, 64, 58), 0.45), { rust: leaking ? 0.45 : 0.05, gloss: 0.25 });

  // asset plate on the wall beside the joint, clear of the drip path
  const plateW = textWidth(c.tag, 36) + 66;
  const side = leakX + 90 + plateW < cx + hw - 20 ? 1 : -1;
  const plX = side > 0 ? leakX + 95 : leakX - 95 - plateW;
  const plY = clamp(py + r + 70, cy - hh + 60, floorY - 140);
  assetPlate(S, L, plX, plY, c.tag, { capH: 36, style: 'yellow' });

  // the leak: rust streak, wet wall, hanging and falling drops, puddle
  const streak = fbm(c.defectSeed ^ 2, 46, 3);
  if (leaking || jointState === 'repaired' || jointState === 'repaired2') {
    const residue = !leaking;
    const len = floorY - leakTopY;
    S.each(leakX - 110, leakTopY, leakX + 110, floorY, (x, y, i) => {
      const tt = (y - leakTopY) / len;
      const half = 22 + 46 * tt + 22 * streak(x, y);
      const dx = Math.abs(x - leakX - 10 * Math.sin(y / 70));
      if (dx > half + 3) return;
      const a = (1 - smooth(half * 0.75, half, dx)) * (residue ? 0.1 : 1);
      S.tint(i, [0.56, 0.54, 0.52], a);
      S.tint(i, [0.86, 0.66, 0.46], a * (1 - tt) * 0.8); // rust near the joint
      if (!residue) S.gloss[i] = Math.max(S.gloss[i], 0.45 * a);
      if (!residue && Math.abs(dx - half) < 2.5) S.tint(i, [0.72, 0.64, 0.54], 0.5); // tide line
    });
  }
  if (leaking) {
    // wet underside of the pipe near the joint
    S.each(leakX - 70, py, leakX + 70, py + r + 2, (x, y, i) => {
      if (S.hgt[i] < 40) return;
      const a = (1 - Math.abs(x - leakX) / 70) * smooth(py, py + r, y);
      S.tint(i, [0.7, 0.7, 0.72], a);
      S.gloss[i] = Math.max(S.gloss[i], 0.9 * a);
    });
    // hanging drops
    for (let k = 0; k < 3; k++) {
      const dx = leakX + dr.range(-16, 16);
      const dy = leakTopY + 6 + k * 2;
      const rx = dr.range(5, 7);
      const ry = rx * 1.5;
      S.each(dx - rx - 2, dy - ry - 4, dx + rx + 2, dy + ry + 2, (x, y, i) => {
        const yy = (y - dy) / ry;
        const w = yy < 0 ? rx * (0.35 + 0.65 * (1 + yy)) : rx * Math.sqrt(Math.max(0, 1 - yy * yy));
        const d = Math.abs(x - dx) / Math.max(0.5, w);
        if (d > 1 || yy < -1.3) return;
        S.blend(i, d > 0.7 ? rgb(40, 46, 52) : rgb(120, 134, 146), 0.9);
        const hl = Math.hypot(x - dx + rx * 0.3, y - dy + ry * 0.25);
        if (hl < 2.2) S.emit[i] = 0.9;
        S.hgt[i] = 100;
        S.gloss[i] = 0;
        S.metal[i] = 0;
      });
    }
    // falling drops (motion streaks)
    for (let k = 0; k < 3; k++) {
      const dx = leakX + dr.range(-4, 4);
      const dy = leakTopY + 60 + k * dr.range(70, 110);
      if (dy > floorY - 20) continue;
      S.each(dx - 5, dy - 22, dx + 5, dy + 8, (x, y, i) => {
        const a = (1 - Math.abs(x - dx) / 5) * (y < dy ? 1 - (dy - y) / 22 : 1 - (y - dy) / 8);
        if (a <= 0) return;
        S.tint(i, [0.5, 0.56, 0.62], a);
        if (Math.abs(x - dx + 1) < 1.2 && y < dy) S.emit[i] += 0.35 * a;
      });
    }
    // puddle on the floor
    const pcx = leakX + dr.range(-30, 30);
    const pcy = floorY + dr.range(30, 50);
    const pr = dr.range(130, 170);
    const harm = Array.from({ length: 5 }, (_, k) => ({ f: k + 2, p: dr() * 6.28, a: dr.range(0.05, 0.12) }));
    S.each(pcx - pr * 1.4, floorY, pcx + pr * 1.4, pcy + pr * 0.6, (x, y, i) => {
      const ang = Math.atan2((y - pcy) * 2.4, x - pcx);
      let rr = pr;
      for (const h of harm) rr *= 1 + h.a * Math.sin(h.f * ang + h.p);
      const d = Math.hypot(x - pcx, (y - pcy) * 2.4) / rr;
      if (d > 1) return;
      const a = smooth(1, 0.93, d);
      S.tint(i, [0.5, 0.5, 0.52], a);
      if (d > 0.9 && d < 1) S.tint(i, [0.8, 0.8, 0.8], 0.6);
      // ripple rings under the drip
      const rr2 = Math.hypot(x - leakX, (y - pcy) * 2.4);
      if (a > 0.5 && Math.abs(Math.sin(rr2 * 0.22)) < 0.12 && rr2 < 90) S.emit[i] += 0.08;
      S.gloss[i] = 0.25 + 0.35 * a;
      S.hgt[i] = S.hgt[i] * (1 - a);
    });
    const env = (x, y) => 0.05 + 0.5 * Math.exp(-(((x - leakX - 60) / 200) ** 2) - ((y - pcy + 6) / 12) ** 2);
    S.env = env;
  }

  return {
    view: {
      cx: clamp((leakX + cx) / 2, cx - 120, cx + 120),
      cy: clamp(cy + rng.range(-40, 40), cy - 90, cy + 90),
      span: 1100 + rng.range(-30, 60),
      tv: rng.range(-0.06, 0.03),
      th: rng.range(-0.1, 0.1),
      roll: rng.range(-1.5, 1.5),
    },
  };
}

const RENDERERS = { wall: wallScene, ceiling: ceilingScene, tile: tileScene, pipe: pipeScene };

// ---------------------------------------------------------------------------------------------
// Light, shading, camera, phone pipeline
// ---------------------------------------------------------------------------------------------

/** The visit's light: direction (from above), colour temperature, a soft daylight gradient. */
function lightFor(seed, scene, placeSeed = seed, turn = 0, warmTo = null) {
  const r = rngFrom(seed);
  const place = rngFrom(placeSeed ^ 0x9a9a);
  const ang = scene === 'tile' || scene === 'ceiling' ? r.range(0, Math.PI * 2) : -Math.PI / 2 + r.range(-0.9, 0.9);
  const s = r.range(0.35, 0.65);
  const d = [Math.cos(ang) * s, Math.sin(ang) * s, 1];
  const n = Math.hypot(...d);
  const drawn = r(); // always drawn, so the rest of this visit's light is unchanged by warmTo
  const warm = warmTo == null ? drawn : clamp(warmTo);
  return {
    warm,
    dir: d.map((v) => v / n),
    ambient: r.range(0.42, 0.52),
    diffuse: r.range(0.55, 0.65),
    spec: r.range(0.35, 0.55),
    color: mix([0.95, 1.0, 1.07], [1.07, 1.0, 0.88], warm),
    // weak daylight gradient (turns with the time of day) + light pools from the place's own fittings
    grad: { ang: place.range(0, Math.PI * 2) + turn + r.range(-0.4, 0.4), k: r.range(0.06, 0.13) },
    pools: [0, 1].map(() => ({ x: FRAME.cx + place.range(-1000, 1000), y: FRAME.cy + place.range(-760, 760), r: place.range(380, 760), k: place.range(0.15, 0.35) * r.range(0.8, 1.2) })),
  };
}

function shadeSurface(S, L, pools = []) {
  const { w, h } = S;
  const out = new Float32Array(w * h * 3);
  const [lx, ly, lz] = L.dir;
  const hn = Math.hypot(lx, ly, lz + 1);
  const hx = lx / hn;
  const hy = ly / hn;
  const hz = (lz + 1) / hn;
  const gc = Math.cos(L.grad.ang) / 1100;
  const gs = Math.sin(L.grad.ang) / 1100;
  const allPools = [...L.pools, ...pools];
  const { alb, hgt, gloss, metal, shad, emit } = S;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const gx = (hgt[x < w - 1 ? i + 1 : i] - hgt[x > 0 ? i - 1 : i]) * 0.5;
      const gy = (hgt[y < h - 1 ? i + w : i] - hgt[y > 0 ? i - w : i]) * 0.5;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * inv;
      const ny = -gy * inv;
      const nz = inv;
      const ndl = Math.max(0, nx * lx + ny * ly + nz * lz);
      let field = 1 + L.grad.k * ((x - FRAME.cx) * gc + (y - FRAME.cy) * gs);
      for (const p of allPools) field += p.k * Math.exp(-(((x - p.x) ** 2 + (y - p.y) ** 2) / (p.r * p.r)));
      const ill = field * shad[i];
      const m = metal[i];
      const g = gloss[i];
      const diff = (L.ambient + L.diffuse * ndl) * (1 - 0.75 * m);
      let spec = 0;
      if (g > 0) {
        const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
        spec = g * L.spec * Math.pow(ndh, 12 + 90 * g);
        if (S.env) spec += g * 0.5 * S.env(x + nx * 90, y + ny * 90);
      }
      // metals reflect a bright ceiling above and a darker room below
      const env = m > 0 ? m * (0.3 + 0.9 * smooth(0.1, -0.85, ny) + 0.25 * smooth(0, 0.6, Math.abs(nx))) : 0;
      const e = emit[i];
      for (let k = 0; k < 3; k++) out[i * 3 + k] = (alb[i * 3 + k] * (diff + env) + spec) * ill * L.color[k] + e;
    }
  }
  return out;
}

function solve8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Projective map taking the 4 `src` points onto the 4 `dst` points. */
function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  return [...solve8(A, b), 1];
}

/** Texture-space quad seen by the shot: keystone (tv top/bottom, th left/right), roll, zoom, shift. */
function viewQuad(view, shot, W, H) {
  const span = view.span / (shot.zoom ?? 1);
  const hw = span / 2;
  const hh = (span * H) / W / 2;
  const tv = view.tv + (shot.tv ?? 0);
  const th = view.th + (shot.th ?? 0);
  const a = (((view.roll ?? 0) + (shot.rot ?? 0)) * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([sx, sy]) => {
    const x = sx * hw * (1 - sy * tv);
    const y = sy * hh * (1 - sx * th);
    return [view.cx + (shot.dx ?? 0) + x * ca - y * sa, view.cy + (shot.dy ?? 0) + x * sa + y * ca];
  });
}

function photograph(rad, tw, th, W, H, quad, { motion = null } = {}) {
  const m = homography(
    [
      [0, 0],
      [W, 0],
      [W, H],
      [0, H],
    ],
    quad,
  );
  const offs = [];
  if (motion) {
    const n = Math.max(4, Math.ceil(Math.hypot(motion[0], motion[1]) / 1.5));
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1) - 0.5;
      offs.push([0.5 + motion[0] * t + ((k % 2) - 0.5) * 0.5, 0.5 + motion[1] * t + (((k >> 1) % 2) - 0.5) * 0.5]);
    }
  } else {
    for (const oy of [0.25, 0.75]) for (const ox of [0.25, 0.75]) offs.push([ox, oy]);
  }
  const out = new Float32Array(W * H * 3);
  const inv = 1 / offs.length;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (const [ox, oy] of offs) {
        const u = x + ox;
        const v = y + oy;
        const den = m[6] * u + m[7] * v + 1;
        let X = (m[0] * u + m[1] * v + m[2]) / den - 0.5;
        let Y = (m[3] * u + m[4] * v + m[5]) / den - 0.5;
        X = X < 0 ? 0 : X > tw - 1.001 ? tw - 1.001 : X;
        Y = Y < 0 ? 0 : Y > th - 1.001 ? th - 1.001 : Y;
        const x0 = X | 0;
        const y0 = Y | 0;
        const fx = X - x0;
        const fy = Y - y0;
        const i00 = (y0 * tw + x0) * 3;
        const i10 = i00 + 3;
        const i01 = i00 + tw * 3;
        const i11 = i01 + 3;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        r += rad[i00] * w00 + rad[i10] * w10 + rad[i01] * w01 + rad[i11] * w11;
        g += rad[i00 + 1] * w00 + rad[i10 + 1] * w10 + rad[i01 + 1] * w01 + rad[i11 + 1] * w11;
        b += rad[i00 + 2] * w00 + rad[i10 + 2] * w10 + rad[i01 + 2] * w01 + rad[i11 + 2] * w11;
      }
      const o = (y * W + x) * 3;
      out[o] = r * inv;
      out[o + 1] = g * inv;
      out[o + 2] = b * inv;
    }
  }
  return out;
}

/** Phone pipeline: auto exposure, vignette, roll-off, sharpening, sensor noise -> Jimp. */
function develop(img, W, H, { gain = 1, target = 0.5, vignette = 0.3, noise: nAmt = 0.012, seed = 1, blur = 0 }) {
  // auto exposure on mean luminance (ignoring blown light panels)
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < img.length; i += 3 * 7) {
    const l = 0.3 * img[i] + 0.59 * img[i + 1] + 0.11 * img[i + 2];
    if (l < 1.2) {
      sum += l;
      cnt++;
    }
  }
  const ev = (target / Math.max(0.05, sum / Math.max(1, cnt))) * gain;
  const vr = rngFrom(seed ^ 0x51);
  const cxh = W / 2 + vr.range(-0.12, 0.12) * W;
  const cyh = H / 2 + vr.range(-0.12, 0.12) * H;
  const maxR2 = (W * W + H * H) / 4;
  const lin = new Float32Array(img.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r2 = ((x - cxh) ** 2 + (y - cyh) ** 2) / maxR2;
      const v = ev * (1 - vignette * r2 * (0.7 + 0.3 * r2));
      const o = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        let c = img[o + k] * v;
        c = c < 0.78 ? c : 0.78 + 0.22 * (1 - Math.exp(-(c - 0.78) / 0.22)); // highlight roll-off
        lin[o + k] = c;
      }
    }
  }
  // optional defocus / shake (repeated box blur), then unsharp mask like a phone ISP
  let base = lin;
  for (let pass = 0; pass < blur; pass++) base = box3(base, W, H);
  const soft = box3(base, W, H);
  const rng = rngFrom(seed);
  const chroma = new Float32Array(Math.ceil(W / 3) * Math.ceil(H / 3) * 2).map(() => rng.gauss() * nAmt * 0.7);
  const cw = Math.ceil(W / 3);
  const out = new Jimp({ width: W, height: H, color: 0x000000ff });
  const data = out.bitmap.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const ci = (Math.floor(y / 3) * cw + Math.floor(x / 3)) * 2;
      const l = 0.3 * base[o] + 0.59 * base[o + 1] + 0.11 * base[o + 2];
      const n = rng.gauss() * nAmt * (0.6 + 0.9 * Math.sqrt(Math.max(0, l))) * (gain < 0.6 ? 2.6 : 1);
      const cr = [chroma[ci], 0, chroma[ci + 1]];
      for (let k = 0; k < 3; k++) {
        const v = base[o + k] + 0.45 * (base[o + k] - soft[o + k]) + n + cr[k];
        data[(y * W + x) * 4 + k] = Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, v), 0.96) * 255)));
      }
      data[(y * W + x) * 4 + 3] = 255;
    }
  }
  return out;
}

function box3(src, W, H) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const a = Math.max(0, x - 1);
      const b = Math.min(W - 1, x + 1);
      for (let k = 0; k < 3; k++) tmp[(y * W + x) * 3 + k] = (src[(y * W + a) * 3 + k] + src[(y * W + x) * 3 + k] + src[(y * W + b) * 3 + k]) / 3;
    }
  }
  for (let y = 0; y < H; y++) {
    const a = Math.max(0, y - 1);
    const b = Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      for (let k = 0; k < 3; k++) out[(y * W + x) * 3 + k] = (tmp[(a * W + x) * 3 + k] + tmp[(y * W + x) * 3 + k] + tmp[(b * W + x) * 3 + k]) / 3;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// EXIF (APP1): camera make/model, orientation and capture-time fields
// ---------------------------------------------------------------------------------------------

/** Capture time written into the bundled files: a camera with an unset clock (readers ignore it). */
export const UNSET_EXIF_TIME = '0000:00:00 00:00:00';

/** Minimal big-endian TIFF/EXIF block: IFD0 {Make, Model, Orientation, Software, DateTime, ExifIFD}, ExifIFD {DateTimeOriginal, DateTimeDigitized}. */
export function buildExifSegment({ make = 'Ghostline', model = 'Sample photo', software = 'ghostline sample generator', time = UNSET_EXIF_TIME } = {}) {
  const ascii = (s) => Buffer.from(`${s}\0`, 'latin1');
  const ifd0 = [
    [0x010f, 2, ascii(make)],
    [0x0110, 2, ascii(model)],
    [0x0112, 3, 1],
    [0x0131, 2, ascii(software)],
    [0x0132, 2, ascii(time)],
    [0x8769, 4, 0], // patched below
  ];
  const exif = [
    [0x9003, 2, ascii(time)],
    [0x9004, 2, ascii(time)],
  ];
  const ifdSize = (n) => 2 + n * 12 + 4;
  const extra = (entries) => entries.reduce((s, [, , v]) => s + (Buffer.isBuffer(v) && v.length > 4 ? v.length + (v.length % 2) : 0), 0);
  const ifd0At = 8;
  const ifd0DataAt = ifd0At + ifdSize(ifd0.length);
  const exifAt = ifd0DataAt + extra(ifd0);
  const exifDataAt = exifAt + ifdSize(exif.length);
  const total = exifDataAt + extra(exif);
  const b = Buffer.alloc(total);
  b.write('MM', 0, 'latin1');
  b.writeUInt16BE(42, 2);
  b.writeUInt32BE(ifd0At, 4);
  ifd0[5][2] = exifAt;
  const writeIfd = (at, entries, dataAt) => {
    b.writeUInt16BE(entries.length, at);
    let p = at + 2;
    let d = dataAt;
    for (const [tag, type, v] of entries) {
      b.writeUInt16BE(tag, p);
      b.writeUInt16BE(type, p + 2);
      if (type === 2) {
        b.writeUInt32BE(v.length, p + 4);
        if (v.length <= 4) v.copy(b, p + 8);
        else {
          b.writeUInt32BE(d, p + 8);
          v.copy(b, d);
          d += v.length + (v.length % 2);
        }
      } else if (type === 3) {
        b.writeUInt32BE(1, p + 4);
        b.writeUInt16BE(v, p + 8);
      } else {
        b.writeUInt32BE(1, p + 4);
        b.writeUInt32BE(v, p + 8);
      }
      p += 12;
    }
    b.writeUInt32BE(0, p);
  };
  writeIfd(ifd0At, ifd0, ifd0DataAt);
  writeIfd(exifAt, exif, exifDataAt);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), b]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** Puts an APP1 EXIF segment right after SOI (replacing a JFIF APP0, as phone cameras do). */
export function withExif(jpeg, segment = buildExifSegment()) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  let p = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) p = 4 + jpeg.readUInt16BE(4);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(p)]);
}

// ---------------------------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------------------------

export async function encodeJpeg(img, maxBytes = MAX_BYTES) {
  for (const q of [84, 80, 76, 72, 68, 64, 58, 52, 46]) {
    const buf = withExif(await img.getBuffer(JimpMime.jpeg, { quality: q }));
    if (buf.length <= maxBytes) return buf;
  }
  img.resize({ w: Math.round(img.bitmap.width * 0.75), h: Math.round(img.bitmap.height * 0.75) });
  return withExif(await img.getBuffer(JimpMime.jpeg, { quality: 60 }));
}

/**
 * Renders one photo. `shot` = {dx, dy, zoom, rot, tv, th, gain, grainSeed, lightSeed, motion?, blur?}.
 * Call loadAssets() first.
 */
export async function renderPhoto({ scene, seed, matSeed, state, tag, look, defectSeed, W, H, shot }) {
  await loadAssets();
  const S = new Surface(TEX.w, TEX.h);
  // Same-place repair visits keep roughly the reporter's white balance (shot.warmOf = the before shot's light seed).
  const warmTo = shot.warmOf == null ? null : lightFor(shot.warmOf, scene, seed).warm + (shot.warmShift ?? 0);
  const light = lightFor(shot.lightSeed ?? shot.grainSeed, scene, seed, shot.lightTurn ?? 0, warmTo);
  const res = RENDERERS[scene](S, { seed, matSeed: matSeed ?? seed, state, tag, look, defectSeed, light });
  const rad = shadeSurface(S, light, res.pools || []);
  const quad = viewQuad(res.view, shot, W, H);
  const img = photograph(rad, S.w, S.h, W, H, quad, { motion: shot.motion ?? null });
  const target = { wall: 0.56, ceiling: 0.58, tile: 0.48, pipe: 0.46 }[scene];
  const vr = rngFrom((shot.grainSeed ?? 1) ^ 0x7e7);
  return develop(img, W, H, { gain: shot.gain ?? 1, target, vignette: vr.range(0.03, 0.08), noise: vr.range(0.009, 0.014), seed: shot.grainSeed ?? 1, blur: shot.blur ?? 0 });
}

/** Asset tag of the neighbouring asset (last number + 4): FLR-2-208 -> FLR-2-212, AHU-2-CND -> AHU-6-CND. */
export function neighbourTag(tag) {
  const s = String(tag);
  const m = /(\d+)(?!.*\d)/.exec(s);
  if (!m) return `${s}-B`;
  const next = String(Number(m[1]) + 4).padStart(m[1].length, '0');
  return s.slice(0, m.index) + next + s.slice(m.index + m[1].length);
}

/**
 * Plans the before/after render (or copy) for each case. Pure; exported for tests.
 * `variants[caseId]` re-seeds a case (generate() bumps it until the photo hashes are far enough
 * apart from every other case's; see photoHashProblems).
 */
export function planPhotos(cases, variants = {}) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const seedOf = (id) => hashSeed(variants[id] ? `${id}~${variants[id]}` : id);
  // The repair visit: another time of day (light), a step to the side, a little closer, a slight
  // tilt: a 2-6 % camera move before lineUp() below brings same-place visits within about 1-2 %.
  const repairShot = (id) => {
    const sd = seedOf(id);
    const r = rngFrom(sd ^ 0xa5a5);
    return {
      dx: r.sign() * r.range(24, 60),
      dy: r.sign() * r.range(16, 40),
      zoom: r.range(1.03, 1.08),
      rot: r.sign() * r.range(1, 3),
      tv: r.range(-0.03, 0.03),
      th: r.range(-0.04, 0.04),
      gain: r.range(0.95, 1.05),
      lightTurn: Math.PI + r.range(-0.7, 0.7), // another time of day: the light falls the other way
      grainSeed: sd ^ 2,
      lightSeed: sd ^ 0xb00b,
    };
  };
  // A repair visit lined up with the ghost of the before photo: a third of the step, half the zoom, less tilt.
  const lineUp = (j) => ({ ...j, dx: j.dx * 0.35, dy: j.dy * 0.35, zoom: 1 + (j.zoom - 1) * 0.5, rot: j.rot * 0.4, tv: j.tv * 0.4, th: j.th * 0.4 });
  return cases.map((c) => {
    const seed = seedOf(c.id);
    const tag = c.meta.assetTag || c.id.toUpperCase();
    const src = c.scenario === 'recurrence' ? byId.get(c.meta.recurrenceOf) : null;
    const sceneSeed = src ? seedOf(src.id) : seed;
    const look = c.look ?? src?.look ?? null;
    const before = {
      scene: c.scene,
      seed: sceneSeed,
      matSeed: sceneSeed,
      look,
      state: 'defect',
      tag,
      defectSeed: sceneSeed ^ 0x5eed,
      shot: { dx: 0, dy: 0, zoom: 1, rot: 0, gain: 1, grainSeed: seed ^ 1, lightSeed: seed ^ 0x1e1e },
    };
    // Came back: the earlier repair is in the photo and the problem is back, shot from about where
    // the earlier repair photo was taken, so it matches that ticket.
    if (src) {
      const prev = lineUp(repairShot(src.id)); // where the earlier (lined-up) repair photo was taken
      before.state = 'recurred';
      before.shot = { ...prev, dx: prev.dx + 12, dy: prev.dy - 8, rot: prev.rot * 0.5, gain: 0.97, grainSeed: seed ^ 3, lightSeed: seed ^ 0x1e1e };
    }
    const jitter = repairShot(c.id);
    const r = rngFrom(seed ^ 0x5a5a);
    // Same-place after photos are lined up (above) and keep the reporter's white balance within a few
    // hundred kelvin; the light direction still changes with the time of day (#53: live-01 read as elsewhere).
    const lined = (j) => ({
      ...lineUp(j),
      warmOf: before.shot.lightSeed,
      warmShift: rngFrom(seed ^ 0xc01d).range(-0.12, 0.12),
    });
    let after;
    switch (c.scenario) {
      case 'pass':
        after = { render: { ...before, state: 'repaired', shot: lined(jitter) } };
        break;
      case 'recurrence':
        // A closer, recentred shot of the new coupling: must not look like a copy of the earlier ticket's after photo.
        after = { render: { ...before, state: 'repaired2', shot: { ...lined(jitter), dx: before.shot.dx - Math.sign(before.shot.dx || 1) * 14, dy: before.shot.dy, zoom: 1.12 } } };
        break;
      case 'fail':
        // Partial repair (paint over part of the crack / filler in the broken tile), a step closer.
        after = { render: { ...before, state: 'still', shot: { ...lined(jitter), zoom: lined(jitter).zoom + 0.04 } } };
        break;
      case 'wrong-place':
        // The neighbouring asset: same materials, different spot and fittings, a different plate.
        after = { render: { ...before, seed: seed ^ 0x777, defectSeed: seed ^ 0x778, tag: neighbourTag(tag), state: 'clean', shot: jitter } };
        break;
      case 'uncertain':
        // Dark, tilted, shaken and framed off to the side: you can't tell what was done.
        after = {
          render: {
            ...before,
            state: 'repaired',
            shot: { ...jitter, warmOf: before.shot.lightSeed, dx: r.sign() * r.range(260, 320), dy: r.sign() * r.range(150, 200), zoom: 1.7, rot: r.pick([-24, 21, 27]), gain: 0.4, motion: [r.range(14, 22), r.range(-8, 8)], blur: 2 },
          },
        };
        break;
      case 'identical':
        after = { copyOf: { id: c.id, which: 'before' } };
        break;
      case 'reused':
        after = { copyOf: { id: c.meta.reuseAfterFrom, which: 'after' } };
        break;
      default:
        throw new Error(`Unknown scenario ${c.scenario} for ${c.id}`);
    }
    return { id: c.id, before, after };
  });
}

/** Builds the manifest the Audit UI reads (static/audit/public/sample/manifest.json). */
export function buildManifest(cases, { source = 'placeholder', files = {}, generatedAt = null } = {}) {
  const ordered = [...cases.filter((c) => c.kind === 'history'), ...cases.filter((c) => c.kind !== 'history')];
  return {
    version: 1,
    source,
    generatedAt: generatedAt ?? new Date().toISOString(),
    cases: ordered.map((c) => ({
      id: c.id,
      kind: c.kind,
      scenario: c.scenario ?? null,
      meta: c.meta,
      before: files[c.id]?.before ?? `sample/${c.id}/before.jpg`,
      after: files[c.id]?.after === null ? null : files[c.id]?.after ?? `sample/${c.id}/after.jpg`,
    })),
  };
}

/** dHash limits the bundled set must meet (src/contracts.js THRESHOLDS: IDENTICAL 4, REUSED 8, RECURRENCE_CANDIDATE 18). */
export const PHOTO_HASH_RULES = Object.freeze({
  afterVsOtherCase: 12, // > this: an after photo never looks reused from an unrelated ticket
  beforeVsOtherCase: 18, // > this: unrelated tickets are never recurrence candidates
  beforeVsAfter: 10, // >= this for rendered afters: never "identical to before" (DHASH_IDENTICAL 4), with margin
  // The came-back ticket's before photo vs the earlier ticket's after photo: linked on the hash alone
  // (no model) needs DHASH_IDENTICAL < d <= DHASH_REUSED; at <= DHASH_IDENTICAL it is the same picture
  // (a recycled photo, which Ghostline never links as a recurrence).
  recurrenceBeforeVsSourceAfterMin: 5,
  recurrenceBeforeVsSourceAfter: 8,
});

/** Cases whose photos are meant to match (recurrence pair). */
const relatedPair = (a, b) => a.meta?.recurrenceOf === b.id || b.meta?.recurrenceOf === a.id;

/**
 * Hash problems of case `c` (photo hashes hb/ha) against already-accepted photos `hashes`
 * (Map `${id}/${which}` -> dhash). Pure; exported for tests. Returns human-readable problems.
 */
export function photoHashProblems(c, { before: hb, after: ha }, hashes, casesById) {
  const R = PHOTO_HASH_RULES;
  const problems = [];
  for (const [k, h] of hashes) {
    const [id, which] = k.split('/');
    if (id === c.id) continue;
    const other = casesById.get(id);
    const related = other && relatedPair(c, other);
    const reusePair = c.meta?.reuseAfterFrom === id || other?.meta?.reuseAfterFrom === c.id;
    const db = hamming(hb, h);
    if (!related && db <= R.beforeVsOtherCase) problems.push(`${c.id}/before ~ ${k} = ${db}`);
    if (ha) {
      const da = hamming(ha, h);
      const intended = (reusePair && which === 'after') || (c.scenario === 'reused' && c.meta?.reuseAfterFrom === id);
      if (!intended && da <= R.afterVsOtherCase) problems.push(`${c.id}/after ~ ${k} = ${da}`);
    }
    if (related && c.meta?.recurrenceOf === id && which === 'after' && db > R.recurrenceBeforeVsSourceAfter) {
      problems.push(`${c.id}/before vs ${k} = ${db} (recurrence not detectable)`);
    }
    if (related && c.meta?.recurrenceOf === id && which === 'after' && db < R.recurrenceBeforeVsSourceAfterMin) {
      problems.push(`${c.id}/before vs ${k} = ${db} (same picture: a recycled photo, not a recurrence)`);
    }
  }
  if (ha && !['identical', 'reused'].includes(c.scenario)) {
    const d = hamming(hb, ha);
    if (d < R.beforeVsAfter) problems.push(`${c.id} before ~ after = ${d}`);
  }
  return problems;
}

/** Fixed so regenerating an unchanged set rewrites byte-identical files (manifest included). */
const GENERATED_AT = '2026-12-17T00:00:00.000Z';

export async function generate({ out = DEFAULT_OUT, W = 1024, H = 768, cases = SAMPLE_CASES, log = console.log, maxVariants = 24, only = null } = {}) {
  await loadAssets();
  await mkdir(out, { recursive: true });
  // drop stale case folders (keeps anything that isn't a generated case dir)
  for (const e of await readdir(out).catch(() => [])) {
    if (/^(history|live)-\d+$/.test(e) && !cases.some((c) => c.id === e)) await rm(path.join(out, e), { recursive: true, force: true });
  }
  const casesById = new Map(cases.map((c) => [c.id, c]));
  const variants = {};
  const bytes = new Map(); // `${id}/${which}` -> Buffer
  const hashes = new Map(); // `${id}/${which}` -> dhash
  // Sources (reused / recurrence) come first in SAMPLE_CASES, so copies can read their bytes.
  for (const c of cases) {
    if (only && !only.includes(c.id) && !cases.some((o) => only.includes(o.id) && (o.meta.reuseAfterFrom === c.id || o.meta.recurrenceOf === c.id))) continue;
    let best = null;
    for (let v = 0; v < maxVariants; v++) {
      variants[c.id] = v;
      const p = planPhotos(cases, variants).find((x) => x.id === c.id);
      const before = await encodeJpeg(await renderPhoto({ ...p.before, W, H }));
      let after = null;
      if (p.after.render) {
        after = await encodeJpeg(await renderPhoto({ ...p.after.render, W, H }));
      } else if (p.after.copyOf.id === c.id) {
        after = before;
      } else {
        after = bytes.get(`${p.after.copyOf.id}/${p.after.copyOf.which}`);
        if (!after) throw new Error(`${c.id}: copy source ${p.after.copyOf.id} must come earlier in the case list`);
      }
      const h = { before: await dhash(before), after: await dhash(after) };
      const problems = photoHashProblems(c, h, hashes, casesById);
      if (!best || problems.length < best.problems.length) best = { v, before, after, h, problems };
      if (!problems.length) break;
      log(`  ${c.id} variant ${v}: ${problems.join('; ')}`);
    }
    if (best.problems.length) log(`WARN ${c.id}: ${best.problems.join('; ')}`);
    variants[c.id] = best.v;
    for (const [which, buf] of [['before', best.before], ['after', best.after]]) {
      await mkdir(path.join(out, c.id), { recursive: true });
      await writeFile(path.join(out, c.id, `${which}.jpg`), buf);
      bytes.set(`${c.id}/${which}`, buf);
      hashes.set(`${c.id}/${which}`, best.h[which]);
    }
    log(`${c.id}: ${Math.round(best.before.length / 1024)} KB / ${Math.round(best.after.length / 1024)} KB${best.v ? ` (variant ${best.v})` : ''}`);
  }
  const manifest = buildManifest(cases, { generatedAt: GENERATED_AT });
  if (!only) await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  let total = 0;
  for (const [k, b] of bytes) {
    total += b.length;
    if (b.length > MAX_BYTES) log(`WARN ${k} is ${Math.round(b.length / 1024)} KB`);
  }
  log(`Wrote ${bytes.size} photos (${Math.round(total / 1024)} KB) for ${cases.length} cases + manifest.json to ${path.relative(REPO, out)}`);
  log(`Variants: ${JSON.stringify(Object.fromEntries(Object.entries(variants).filter(([, v]) => v)))}`);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  const size = (opt('--size') || '1024x768').split('x').map(Number);
  generate({
    out: opt('--out') ? path.resolve(opt('--out')) : DEFAULT_OUT,
    W: size[0],
    H: size[1],
    only: opt('--only') ? opt('--only').split(',') : null,
  }).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
